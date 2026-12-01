//! `POST /api/rustc`：在临时目录里运行本机 rustc，把贴进来的代码转成各种编译器文本视图
//! （宏展开、HIR、AST、MIR、LLVM IR）。学习用途的本地工具，只支持单文件、仅标准库。

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use axum::Json;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};
use tokio::io::AsyncReadExt;

use crate::chat::{self, AppState};

/// 一次要看的编译器视图。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum View {
    /// 宏展开后的源码（`-Zunpretty=expanded`）。
    Expanded,
    /// 高层中间表示（`-Zunpretty=hir`）。
    Hir,
    /// 语法树的调试形式（`-Zunpretty=ast-tree`）。
    Ast,
    /// 中端中间表示（`-Zunpretty=mir`）。
    Mir,
    /// LLVM IR（`--emit=llvm-ir=-`，直接打到标准输出）。
    LlvmIr,
}

#[derive(Deserialize)]
pub struct RustcRequest {
    pub code: String,
    pub view: View,
}

/// 一次 rustc 运行的结果：`ok` 为 false 时 `output` 是编译错误原文。
#[derive(Serialize)]
pub struct RustcOutcome {
    pub output: String,
    pub ok: bool,
}

/// 输出超过这个字节数就截断：LLVM IR 这类视图对大文件可以非常大。
pub const MAX_OUTPUT_BYTES: usize = 2_000_000;

/// 同一时刻只允许一个 rustc 在跑，免得读者连点几个视图把机器拖住。
static GATE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// 每个视图对应的 rustc 参数。统一加 edition 2024，并按 lib 编译：
/// 学习片段常常没有 `fn main`，按 bin 编译会被“找不到 main”挡住。
fn rustc_arguments(view: View) -> Vec<&'static str> {
    let flag = match view {
        View::Expanded => "-Zunpretty=expanded",
        View::Hir => "-Zunpretty=hir",
        View::Ast => "-Zunpretty=ast-tree",
        View::Mir => "-Zunpretty=mir",
        View::LlvmIr => "--emit=llvm-ir=-",
    };
    vec![flag, "--edition", "2024", "--crate-type", "lib"]
}

/// 截断超长的输出，并注明。截断点对齐字符边界，不切碎多字节字符。
fn capped(text: &str) -> String {
    if text.len() <= MAX_OUTPUT_BYTES {
        return text.to_string();
    }
    let mut end = MAX_OUTPUT_BYTES;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}\n\n（输出超过 2 MB，已截断）", &text[..end])
}

/// 运行 rustc 拿到视图。临时目录无论成败都删掉。
pub async fn run_rustc(code: &str, view: View) -> Result<RustcOutcome, String> {
    let _guard = GATE.lock().await;
    let dir = temp_dir_for_run()?;
    let result = run_in(&dir, code, view).await;
    let _ = std::fs::remove_dir_all(&dir);
    result
}

fn temp_dir_for_run() -> Result<PathBuf, String> {
    let name = chat::generate_token().map_err(|error| format!("无法生成临时目录名：{error}"))?;
    let dir = std::env::temp_dir().join(format!("peruse-rustc-{name}"));
    std::fs::create_dir_all(&dir).map_err(|error| format!("无法创建临时目录：{error}"))?;
    Ok(dir)
}

async fn run_in(dir: &Path, code: &str, view: View) -> Result<RustcOutcome, String> {
    std::fs::write(dir.join("input.rs"), code)
        .map_err(|error| format!("无法写入临时文件：{error}"))?;

    let mut command = tokio::process::Command::new(find_rustc()?);
    command
        .current_dir(dir)
        .arg("input.rs")
        .args(rustc_arguments(view))
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        // 只给 rustc 及其工具链必需的环境。注意这不是沙箱：下面白名单里的变量（HOME、
        // RUSTUP_HOME 等）仍能被贴进来的代码用 env!() 读到并嵌进输出；其余环境变量不可见。
        // RUSTC_BOOTSTRAP 让 -Z 参数在稳定版 rustc 上也能用；PATH 里常见的 rustc 是 rustup 的
        // 垫片，没有 RUSTUP_HOME/CARGO_HOME/HOME 它不知道该跑哪个工具链。
        .env_clear()
        .env("RUSTC_BOOTSTRAP", "1");
    for name in [
        "SystemRoot",
        "TEMP",
        "TMP",
        "HOME",
        "USERPROFILE",
        "CARGO_HOME",
        "RUSTUP_HOME",
        "RUSTUP_TOOLCHAIN",
    ] {
        if let Some(value) = std::env::var_os(name) {
            command.env(name, value);
        }
    }

    let mut child = command
        .spawn()
        .map_err(|error| format!("无法启动 rustc：{error}"))?;
    let mut stdout = child.stdout.take().expect("stdout 已设为 piped");
    let mut stderr = child.stderr.take().expect("stderr 已设为 piped");
    let mut out_bytes = Vec::new();
    let mut err_bytes = Vec::new();
    // 先把两路输出读完再等退出，避免管道写满导致 rustc 卡住；整体限时。
    let finished = tokio::time::timeout(Duration::from_secs(20), async {
        let read_stdout = stdout.read_to_end(&mut out_bytes);
        let read_stderr = stderr.read_to_end(&mut err_bytes);
        let (read_stdout, read_stderr) = tokio::join!(read_stdout, read_stderr);
        read_stdout?;
        read_stderr?;
        child.wait().await
    })
    .await;

    // 出错和超时都一样：杀掉、等它真的退出再返回。不然紧接着的删目录会失败——
    // 子进程的当前工作目录就是临时目录，目录句柄没释放前 Windows 不让删。
    let status = match finished {
        Ok(Ok(status)) => status,
        Ok(Err(error)) => {
            let _ = child.start_kill();
            let _ = child.wait().await;
            return Err(format!("等待 rustc 结束失败：{error}"));
        }
        Err(_) => {
            let _ = child.start_kill();
            let _ = child.wait().await;
            return Err(
                "编译超时（20 秒），已停止。试试更短的代码，或先用 AI 帮你缩小问题。".to_string(),
            );
        }
    };

    if status.success() {
        return Ok(RustcOutcome {
            output: capped(&String::from_utf8_lossy(&out_bytes)),
            ok: true,
        });
    }
    // 编译错误在 stderr；万一有实现把错误打到 stdout，也不要让读者看到空结果。
    let error_bytes = if err_bytes.is_empty() {
        &out_bytes
    } else {
        &err_bytes
    };
    Ok(RustcOutcome {
        output: capped(&String::from_utf8_lossy(error_bytes)),
        ok: false,
    })
}

/// 在 PATH 里找 rustc 的完整路径。子进程用精简环境启动，不能靠它自己找。
fn find_rustc() -> Result<PathBuf, String> {
    if let Some(path) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path) {
            for name in ["rustc.exe", "rustc"] {
                let candidate = dir.join(name);
                if candidate.is_file() {
                    return Ok(candidate);
                }
            }
        }
    }
    Err("找不到 rustc：请确认已安装，并且它在 PATH 里。".to_string())
}

pub(crate) async fn handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(request): Json<RustcRequest>,
) -> Response {
    if let Err(response) = chat::ensure_token(&headers, &state.token) {
        return response;
    }
    match run_rustc(&request.code, request.view).await {
        Ok(outcome) => (StatusCode::OK, Json(outcome)).into_response(),
        Err(reason) => chat::error_response(StatusCode::INTERNAL_SERVER_ERROR, &reason),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::http::{Request, StatusCode, header};
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    /// 带一个自定义宏和一个小函数的样例：展开视图能看出 m!() 变成了什么。
    /// 函数是 pub 的：lib crate 只为导出的函数生成代码，不然 LLVM IR 里什么都看不到。
    const SAMPLE: &str =
        "macro_rules! m { () => { pub fn f() {} } }\nm!();\npub fn g() -> i32 { 7 }\n";
    /// 编不过的样例：类型错误，rustc 会把错误打到 stderr。
    const BROKEN: &str = "fn g() { let x: u32 = \"not a number\"; }\n";

    #[test]
    fn each_view_maps_to_its_rustc_arguments() {
        for (view, flag) in [
            (View::Expanded, "-Zunpretty=expanded"),
            (View::Hir, "-Zunpretty=hir"),
            (View::Ast, "-Zunpretty=ast-tree"),
            (View::Mir, "-Zunpretty=mir"),
            (View::LlvmIr, "--emit=llvm-ir=-"),
        ] {
            let args = rustc_arguments(view);
            assert!(
                args.contains(&flag),
                "{view:?} 应包含 {flag}，实际 {args:?}"
            );
            // 统一按 lib 编译：代码里可以没有 fn main，学习片段更常见。
            let joined = args.join(" ");
            assert!(
                joined.contains("--edition 2024"),
                "{view:?} 应带 edition 2024，实际 {args:?}"
            );
            assert!(
                joined.contains("--crate-type lib"),
                "{view:?} 应按 lib 编译，实际 {args:?}"
            );
        }
    }

    #[test]
    fn view_names_round_trip_from_json() {
        for (name, expected) in [
            ("expanded", View::Expanded),
            ("hir", View::Hir),
            ("ast", View::Ast),
            ("mir", View::Mir),
            ("llvm-ir", View::LlvmIr),
        ] {
            let request: RustcRequest =
                serde_json::from_str(&format!(r#"{{"code":"fn g(){{}}","view":"{name}"}}"#))
                    .unwrap();
            assert_eq!(request.view, expected);
            assert_eq!(request.code, "fn g(){}");
        }
        assert!(
            serde_json::from_str::<RustcRequest>(r#"{"code":"fn g(){}","view":"asm"}"#).is_err()
        );
    }

    #[test]
    fn oversized_output_is_capped_with_a_note() {
        let small = capped("fn main() {}\n".repeat(3).as_str());
        assert_eq!(small, "fn main() {}\n".repeat(3));

        let big = capped(&"x".repeat(MAX_OUTPUT_BYTES + 10));
        // 截断后不超过上限加注记的长度，且明说被截断。
        assert!(big.len() <= MAX_OUTPUT_BYTES + 100);
        assert!(big.contains("已截断"), "{big}");
    }

    #[tokio::test]
    async fn expanded_view_shows_what_the_macro_becomes() {
        let outcome = run_rustc(SAMPLE, View::Expanded).await.unwrap();

        assert!(outcome.ok);
        // m!() 展开后是 pub fn f() {}；同时还能认出未展开就有的 fn g。
        assert!(
            outcome.output.contains("pub fn f() {}"),
            "{}",
            outcome.output
        );
        assert!(outcome.output.contains("fn g"), "{}", outcome.output);
    }

    #[tokio::test]
    async fn hir_and_ast_views_have_their_own_shape() {
        let hir = run_rustc(SAMPLE, View::Hir).await.unwrap();
        assert!(hir.ok);
        assert!(hir.output.contains("fn g"), "{}", hir.output);

        let ast = run_rustc(SAMPLE, View::Ast).await.unwrap();
        assert!(ast.ok);
        // ast-tree 是调试树，根结点是 Crate。
        assert!(ast.output.contains("Crate {"), "{}", ast.output);
    }

    #[tokio::test]
    async fn mir_view_has_basic_blocks_and_llvm_ir_has_a_definition() {
        let mir = run_rustc(SAMPLE, View::Mir).await.unwrap();
        assert!(mir.ok);
        assert!(mir.output.contains("bb0"), "{}", mir.output);

        let llvm = run_rustc(SAMPLE, View::LlvmIr).await.unwrap();
        assert!(llvm.ok);
        assert!(llvm.output.contains("define"), "{}", llvm.output);
    }

    #[tokio::test]
    async fn compile_errors_come_back_verbatim() {
        // 用 MIR 视图：它在类型检查之后，类型错误会拦下来。
        // （宏展开视图在类型检查之前就停了，类型错误照样能出展开结果。）
        let outcome = run_rustc(BROKEN, View::Mir).await.unwrap();

        assert!(!outcome.ok);
        assert!(outcome.output.contains("error["), "{}", outcome.output);
        // 带上出错的行号，读者才知道改哪里。
        assert!(outcome.output.contains("input.rs:1"), "{}", outcome.output);
    }

    /// 以给定令牌（None 表示不带）调用 `/api/rustc`，返回状态和正文。
    async fn call(state: crate::chat::AppState, token: Option<&str>) -> (StatusCode, String) {
        let mut request = Request::builder()
            .method("POST")
            .uri("/api/rustc")
            .header(header::CONTENT_TYPE, "application/json");
        if let Some(token) = token {
            request = request.header(header::AUTHORIZATION, format!("Bearer {token}"));
        }
        let request = request
            .body(Body::from(
                serde_json::json!({ "code": "fn g() {}", "view": "mir" }).to_string(),
            ))
            .unwrap();
        let response = crate::chat::router(state).oneshot(request).await.unwrap();
        let status = response.status();
        let body = response.into_body().collect().await.unwrap().to_bytes();
        (status, String::from_utf8(body.to_vec()).unwrap())
    }

    fn state() -> crate::chat::AppState {
        crate::chat::AppState {
            // rustc 视图不依赖模型配置，这里给一个不可用的也无妨。
            llm: crate::chat::LlmSetup::Unavailable(String::new()),
            token: "secret-token".to_string(),
            http: crate::chat::new_http_client().unwrap(),
        }
    }

    #[tokio::test]
    async fn rustc_without_a_token_is_rejected() {
        let (status, body) = call(state(), None).await;

        assert_eq!(status, StatusCode::UNAUTHORIZED);
        assert!(body.contains("令牌"), "{body}");
    }

    #[tokio::test]
    async fn rustc_request_with_an_unknown_view_is_rejected() {
        let request = Request::builder()
            .method("POST")
            .uri("/api/rustc")
            .header(header::AUTHORIZATION, "Bearer secret-token")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "code": "fn g() {}", "view": "asm" }).to_string(),
            ))
            .unwrap();
        let response = crate::chat::router(state()).oneshot(request).await.unwrap();

        assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
    }

    #[tokio::test]
    async fn authorized_rustc_request_returns_the_view() {
        let (status, body) = call(state(), Some("secret-token")).await;

        assert_eq!(status, StatusCode::OK);
        assert!(body.contains("\"ok\":true"), "{body}");
        assert!(body.contains("bb0"), "{body}");
    }
}
