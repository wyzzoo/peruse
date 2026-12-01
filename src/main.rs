mod chat;
mod cli;
mod config;
mod prompt;
mod rustc;

use std::path::{Path, PathBuf};

use tower_http::services::ServeDir;

#[tokio::main]
async fn main() {
    let options = match cli::parse(std::env::args().skip(1)) {
        Ok(options) => options,
        Err(message) => {
            eprintln!("peruse: {message}");
            std::process::exit(2);
        }
    };

    let web_dir = Path::new("web/dist");
    if !web_dir.join("index.html").is_file() {
        eprintln!(
            "peruse: 找不到 {}，请先在 web/ 下执行 npm run build，并在仓库根目录启动",
            web_dir.display()
        );
        std::process::exit(2);
    }

    let config_path = options.config_path.unwrap_or_else(|| {
        config::default_config_path().unwrap_or_else(|| PathBuf::from("peruse.toml"))
    });
    // 没有可用的模型配置时照常启动：编辑器不依赖模型，提问时会得到明确提示。
    let llm = match config::load(&config_path) {
        Ok(llm) => chat::LlmSetup::Ready(llm),
        Err(error) => {
            eprintln!("peruse: {error}（AI 问答不可用，编辑器照常可用）");
            chat::LlmSetup::Unavailable(error)
        }
    };
    let token = chat::generate_token().unwrap_or_else(|error| {
        eprintln!("peruse: 无法生成访问令牌：{error}");
        std::process::exit(1);
    });
    let http = chat::new_http_client().unwrap_or_else(|error| {
        eprintln!("peruse: 初始化 HTTP 客户端失败：{error}");
        std::process::exit(1);
    });

    // 只监听回环地址，不暴露到本机以外。
    let listener = match tokio::net::TcpListener::bind(("127.0.0.1", options.port)).await {
        Ok(listener) => listener,
        Err(error) => {
            eprintln!("peruse: 监听 127.0.0.1:{} 失败：{error}", options.port);
            std::process::exit(1);
        }
    };
    // 令牌放在 URL 的片段部分：浏览器不会把它发给服务器，也不会留在服务端日志里。
    let url = format!(
        "http://127.0.0.1:{}/#t={token}",
        listener.local_addr().unwrap().port()
    );

    if options.open_browser {
        if let Err(error) = webbrowser::open(&url) {
            eprintln!("peruse: 打开浏览器失败：{error}，请手动访问 {url}");
        }
    }
    println!("peruse 已启动：{url}");

    let state = chat::AppState { llm, token, http };
    let app = chat::router(state).fallback_service(ServeDir::new(web_dir));
    if let Err(error) = axum::serve(listener, app).await {
        eprintln!("peruse: 服务异常退出：{error}");
        std::process::exit(1);
    }
}
