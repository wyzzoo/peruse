//! `POST /api/chat`：校验令牌后，把前端的结构化提问转成 OpenAI 兼容请求，
//! 并把上游的流式响应原样转回浏览器。服务端不保存会话状态。

use std::time::Duration;

use axum::body::Body;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Json, Router};
use serde_json::json;

use crate::config::LlmConfig;
use crate::prompt::{ChatRequest, build_messages};

/// 模型配置的加载结果。配置不可用时编辑器照常使用，只是提问会被明确拒绝。
#[derive(Clone)]
pub enum LlmSetup {
    Ready(LlmConfig),
    /// 没有加载成功；文本是给读者看的原因，已经包含配置文件路径。
    Unavailable(String),
}

#[derive(Clone)]
pub struct AppState {
    pub llm: LlmSetup,
    /// 每次启动随机生成，前端必须原样带回才能调用。
    pub token: String,
    pub http: reqwest::Client,
}

/// 把 API 挂到路由上；静态文件由调用方作为兜底服务接在后面。
pub fn router(state: AppState) -> Router {
    Router::new()
        .route("/api/chat", post(handler))
        .route("/api/rustc", post(crate::rustc::handler))
        .with_state(state)
}

/// 校验前端带回的启动令牌；不匹配时返回要直接发回的 401 响应。
pub(crate) fn ensure_token(headers: &HeaderMap, token: &str) -> Result<(), Response> {
    let expected = format!("Bearer {token}");
    let presented = headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok());
    if presented == Some(expected.as_str()) {
        Ok(())
    } else {
        Err(error_response(
            StatusCode::UNAUTHORIZED,
            "令牌无效：请从 peruse 启动时打开的地址访问。",
        ))
    }
}

async fn handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(request): Json<ChatRequest>,
) -> Response {
    if let Err(response) = ensure_token(&headers, &state.token) {
        return response;
    }
    // 配置不可用时编辑器照常可用，只是提问会被明确拒绝，并告诉读者原因。
    let llm = match &state.llm {
        LlmSetup::Ready(llm) => llm,
        LlmSetup::Unavailable(reason) => {
            return error_response(
                StatusCode::SERVICE_UNAVAILABLE,
                &format!("模型配置不可用：{reason}。请检查配置（[llm] 的 api_key）后重启 peruse。"),
            );
        }
    };

    let payload = json!({
        "model": llm.model,
        "stream": true,
        "messages": build_messages(&request.history, &request.turn, request.mode),
    });
    let upstream = match state
        .http
        .post(format!(
            "{}/chat/completions",
            llm.base_url.trim_end_matches('/')
        ))
        .bearer_auth(&llm.api_key)
        .json(&payload)
        .send()
        .await
    {
        Ok(upstream) => upstream,
        Err(error) => {
            return error_response(
                StatusCode::BAD_GATEWAY,
                &format!("无法连接模型服务：{}", describe_cause(&error)),
            );
        }
    };
    if !upstream.status().is_success() {
        return relay_error(upstream).await;
    }
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "text/event-stream")
        .header(header::CACHE_CONTROL, "no-cache")
        .body(Body::from_stream(upstream.bytes_stream()))
        .unwrap()
}

/// reqwest 的 `Display` 只说“哪一类错误”，真正的原因（连接被拒、DNS、证书）在 source 链的末端。
/// 整条链拼出来，读者才能判断是地址写错、被代理拦截还是网络问题。
fn describe_cause(error: &reqwest::Error) -> String {
    let mut text = error.to_string();
    let mut cause = std::error::Error::source(error);
    while let Some(current) = cause {
        text.push_str(&format!("：{current}"));
        cause = current.source();
    }
    text
}

/// 上游拒绝请求时，把它的状态码和正文原样带回，让读者看到服务商给出的真实原因
/// （鉴权失败、限流、余额不足等），而不是被包装成一句笼统的错误。
async fn relay_error(upstream: reqwest::Response) -> Response {
    let status =
        StatusCode::from_u16(upstream.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    let body = upstream.text().await.unwrap_or_default();
    (
        status,
        [(header::CONTENT_TYPE, "text/plain; charset=utf-8")],
        body,
    )
        .into_response()
}

/// 生成每次启动唯一的访问令牌。拿不到系统随机源时返回错误，由调用方决定退出：
/// 没有令牌就不应该提供 AI 接口。
pub fn generate_token() -> Result<String, getrandom::Error> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes)?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

/// 连不上上游时不要让读者一直等下去；流式回答本身可能很慢，所以只限制连接阶段。
pub fn new_http_client() -> Result<reqwest::Client, reqwest::Error> {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .build()
}

/// 与 OpenAI 兼容接口的错误形状一致，前端只需按一种格式解析。
pub(crate) fn error_response(status: StatusCode, message: &str) -> Response {
    (status, Json(json!({ "error": { "message": message } }))).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    use axum::http::Request;
    use http_body_util::BodyExt;
    use serde_json::Value;
    use tower::ServiceExt;

    /// mock 上游收到的一次请求。
    #[derive(Debug)]
    struct Recorded {
        authorization: Option<String>,
        body: Value,
    }

    type RecordSink = Arc<Mutex<Vec<Recorded>>>;

    /// mock 上游固定返回的响应。
    #[derive(Clone)]
    struct Canned {
        status: StatusCode,
        body: String,
    }

    impl Canned {
        fn sse(body: &str) -> Self {
            Canned {
                status: StatusCode::OK,
                body: body.to_string(),
            }
        }
    }

    async fn spawn_upstream(canned: Canned, sink: RecordSink) -> String {
        let app = Router::new().route(
            "/v1/chat/completions",
            post(move |headers: HeaderMap, body: String| {
                let canned = canned.clone();
                async move {
                    sink.lock().unwrap().push(Recorded {
                        authorization: headers
                            .get(header::AUTHORIZATION)
                            .and_then(|value| value.to_str().ok())
                            .map(str::to_string),
                        body: serde_json::from_str(&body).unwrap(),
                    });
                    (
                        canned.status,
                        [(header::CONTENT_TYPE, "text/event-stream")],
                        canned.body,
                    )
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        format!("http://{address}/v1")
    }

    fn state_with(base_url: &str) -> AppState {
        AppState {
            llm: LlmSetup::Ready(LlmConfig {
                base_url: base_url.to_string(),
                api_key: "test-key".to_string(),
                model: "test-model".to_string(),
            }),
            token: "secret-token".to_string(),
            http: new_http_client().unwrap(),
        }
    }

    fn sample_request() -> Value {
        json!({
            "history": [],
            "turn": {
                "question": "这是什么？",
                "focus": { "kind": "line", "line": 1 },
                "code": { "language": "rust", "text": "fn main() {}" }
            }
        })
    }

    /// 以给定令牌（None 表示不带）调用 `/api/chat`，返回状态、正文和响应头。
    async fn call(state: AppState, token: Option<&str>) -> (StatusCode, String, HeaderMap) {
        let mut request = Request::builder()
            .method("POST")
            .uri("/api/chat")
            .header(header::CONTENT_TYPE, "application/json");
        if let Some(token) = token {
            request = request.header(header::AUTHORIZATION, format!("Bearer {token}"));
        }
        let request = request
            .body(Body::from(sample_request().to_string()))
            .unwrap();
        let response = router(state).oneshot(request).await.unwrap();
        let status = response.status();
        let headers = response.headers().clone();
        let body = response.into_body().collect().await.unwrap().to_bytes();
        (status, String::from_utf8(body.to_vec()).unwrap(), headers)
    }

    #[tokio::test]
    async fn request_without_a_token_is_rejected_before_reaching_the_upstream() {
        let sink: RecordSink = Arc::default();
        let base_url = spawn_upstream(Canned::sse("data: [DONE]\n\n"), sink.clone()).await;

        let (status, body, _) = call(state_with(&base_url), None).await;

        assert_eq!(status, StatusCode::UNAUTHORIZED);
        assert!(body.contains("\"error\""), "{body}");
        assert!(sink.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn authorized_request_is_forwarded_and_its_stream_is_relayed() {
        let sse = "data: {\"choices\":[{\"delta\":{\"content\":\"你好\"}}]}\n\ndata: [DONE]\n\n";
        let sink: RecordSink = Arc::default();
        let base_url = spawn_upstream(Canned::sse(sse), sink.clone()).await;

        let (status, body, headers) = call(state_with(&base_url), Some("secret-token")).await;

        assert_eq!(status, StatusCode::OK);
        assert_eq!(
            headers.get(header::CONTENT_TYPE).unwrap(),
            "text/event-stream"
        );
        assert_eq!(body, sse);

        let recorded = sink.lock().unwrap();
        assert_eq!(recorded.len(), 1);
        assert_eq!(
            recorded[0].authorization.as_deref(),
            Some("Bearer test-key")
        );
        assert_eq!(recorded[0].body["model"], "test-model");
        assert_eq!(recorded[0].body["stream"], true);
        let request: ChatRequest = serde_json::from_value(sample_request()).unwrap();
        let expected = serde_json::to_value(build_messages(
            &request.history,
            &request.turn,
            request.mode,
        ))
        .unwrap();
        assert_eq!(recorded[0].body["messages"], expected);
    }

    #[tokio::test]
    async fn upstream_error_status_and_body_are_relayed_as_is() {
        let denied = r#"{"error":{"code":"1113","message":"余额不足"}}"#;
        let sink: RecordSink = Arc::default();
        let canned = Canned {
            status: StatusCode::TOO_MANY_REQUESTS,
            body: denied.to_string(),
        };
        let base_url = spawn_upstream(canned, sink.clone()).await;

        let (status, body, _) = call(state_with(&base_url), Some("secret-token")).await;

        assert_eq!(status, StatusCode::TOO_MANY_REQUESTS);
        assert_eq!(body, denied);
    }

    #[tokio::test]
    async fn unreachable_upstream_becomes_a_502_with_an_explanation() {
        // 绑定后立刻释放，得到一个确定没有人监听的端口。
        let released = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = released.local_addr().unwrap();
        drop(released);

        let (status, body, _) = call(
            state_with(&format!("http://{address}/v1")),
            Some("secret-token"),
        )
        .await;

        assert_eq!(status, StatusCode::BAD_GATEWAY);
        assert!(body.contains("无法连接模型服务"), "{body}");
        // reqwest 的 Display 只说“哪一类错误”，真正的原因（被拒、DNS、证书）要带到读者面前。
        assert!(body.contains("os error"), "{body}");
    }

    #[tokio::test]
    async fn unusable_config_is_explained_verbatim_in_a_503() {
        let reason = "读取配置 C:/Users/me/config.toml 失败：系统找不到指定的文件。(os error 2)";
        let mut state = state_with("http://127.0.0.1:1/v1");
        state.llm = LlmSetup::Unavailable(reason.to_string());

        let (status, body, _) = call(state, Some("secret-token")).await;

        assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
        assert!(
            body.contains(&format!("模型配置不可用：{reason}")),
            "{body}"
        );
        // 第一次用的人还没有配置文件：提示要说清该在哪里填什么。
        assert!(body.contains("[llm] 的 api_key"), "{body}");
    }

    #[test]
    fn tokens_are_32_lowercase_hex_digits_and_unique_per_call() {
        let first = generate_token().unwrap();
        let second = generate_token().unwrap();

        for token in [&first, &second] {
            assert_eq!(token.len(), 32);
            assert!(
                token
                    .bytes()
                    .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
            );
        }
        assert_ne!(first, second);
    }
}
