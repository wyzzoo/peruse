mod cli;

use std::path::Path;

use axum::Router;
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

    // 只监听回环地址，不暴露到本机以外。
    let listener = match tokio::net::TcpListener::bind(("127.0.0.1", options.port)).await {
        Ok(listener) => listener,
        Err(error) => {
            eprintln!("peruse: 监听 127.0.0.1:{} 失败：{error}", options.port);
            std::process::exit(1);
        }
    };
    let url = format!(
        "http://127.0.0.1:{}/",
        listener.local_addr().unwrap().port()
    );

    if options.open_browser {
        if let Err(error) = webbrowser::open(&url) {
            eprintln!("peruse: 打开浏览器失败：{error}，请手动访问 {url}");
        }
    }
    println!("peruse 已启动：{url}");

    let app = Router::new().fallback_service(ServeDir::new(web_dir));
    if let Err(error) = axum::serve(listener, app).await {
        eprintln!("peruse: 服务异常退出：{error}");
        std::process::exit(1);
    }
}
