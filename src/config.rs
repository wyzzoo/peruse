use std::path::{Path, PathBuf};

use serde::Deserialize;

/// 模型服务配置。服务端持有，`api_key` 永不下发给前端。
#[derive(Clone, PartialEq)]
pub struct LlmConfig {
    /// OpenAI 兼容接口的基地址，不带末尾斜杠。
    pub base_url: String,
    pub api_key: String,
    pub model: String,
}

/// 手写 Debug 把 key 打码：这个类型以后可能被顺手 `{:?}` 进终端或日志。
impl std::fmt::Debug for LlmConfig {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("LlmConfig")
            .field("base_url", &self.base_url)
            .field("api_key", &"***")
            .field("model", &self.model)
            .finish()
    }
}

pub const DEFAULT_BASE_URL: &str = "https://open.bigmodel.cn/api/paas/v4";
pub const DEFAULT_MODEL: &str = "glm-4.7-flash";

/// 默认配置文件位置：系统配置目录下的 `peruse/config.toml`。
pub fn default_config_path() -> Option<PathBuf> {
    dirs::config_dir().map(|dir| dir.join("peruse").join("config.toml"))
}

/// 读取并解析配置文件；错误信息带上路径，方便读者直接定位。
pub fn load(config_path: &Path) -> Result<LlmConfig, String> {
    let text = std::fs::read_to_string(config_path)
        .map_err(|error| format!("读取配置 {} 失败：{error}", config_path.display()))?;
    parse_config(&text).map_err(|error| format!("配置 {} 有问题：{error}", config_path.display()))
}

#[derive(Deserialize)]
struct FileConfig {
    llm: LlmSection,
}

/// 把错误的 `span` 起点换算成从 1 开始的行列；span 缺失或不在字符边界上时返回 None。
/// 空区间也是合法的出错位置（零宽度的出错点）。
fn position(text: &str, error: &toml::de::Error) -> Option<(usize, usize)> {
    let span = error.span()?;
    let start = span.start.min(text.len());
    if !text.is_char_boundary(start) {
        return None;
    }
    let before = &text[..start];
    let line = before.matches('\n').count() + 1;
    let column = before
        .rsplit('\n')
        .next()
        .unwrap_or_default()
        .chars()
        .count()
        + 1;
    Some((line, column))
}

/// 语法错误只报位置和原因。解析器的信息是固定文字，可以展示；但不能回显出错的那一行：
/// 它可能就是 `api_key = "..."`，而这段文字会显示在页面里。
fn describe_syntax_error(text: &str, error: &toml::de::Error) -> String {
    match position(text, error) {
        Some((line, column)) => format!("第 {line} 行第 {column} 列：{}", error.message()),
        None => error.message().to_string(),
    }
}

/// 结构错误只报位置，不带 serde 的信息：类型错误会把配置里的值格式化进去，
/// 例如漏了引号的纯数字 key。
fn describe_structure_error(text: &str, error: &toml::de::Error) -> String {
    // toml 会给“缺少字段”这类本来没有位置的错误补上根表的区间 0..0，那并不是出错的地方；
    // 真正的类型错误都带着出错的那个值的区间。前提是 llm 是唯一的必填顶层字段，
    // 以后再加必填顶层字段时，缺它的提示也会落到下面这句兜底文案上。
    let is_placeholder = matches!(error.span(), Some(span) if span.start == 0 && span.end == 0);
    match if is_placeholder {
        None
    } else {
        position(text, error)
    } {
        Some((line, column)) => format!("第 {line} 行第 {column} 列的字段类型或名称不对"),
        None => "缺少 [llm] 段，或字段类型不对".to_string(),
    }
}

#[derive(Deserialize)]
struct LlmSection {
    base_url: Option<String>,
    api_key: Option<String>,
    model: Option<String>,
}

/// 解析配置文件内容；`base_url`、`model` 可省略，`llm.api_key` 必填。
///
/// 分两步：先查语法，再按结构反序列化。错误信息里不会出现配置文件里的值。
pub fn parse_config(text: &str) -> Result<LlmConfig, String> {
    let deserializer = toml::de::Deserializer::parse(text).map_err(|error| {
        format!(
            "配置文件不是合法的 TOML：{}",
            describe_syntax_error(text, &error)
        )
    })?;
    let parsed = FileConfig::deserialize(deserializer).map_err(|error| {
        format!(
            "配置文件结构与预期不符：{}",
            describe_structure_error(text, &error)
        )
    })?;
    let api_key = parsed
        .llm
        .api_key
        .filter(|key| !key.trim().is_empty())
        .ok_or("配置缺少 llm.api_key")?;
    Ok(LlmConfig {
        base_url: parsed
            .llm
            .base_url
            .unwrap_or_else(|| DEFAULT_BASE_URL.to_string()),
        api_key,
        model: parsed
            .llm
            .model
            .unwrap_or_else(|| DEFAULT_MODEL.to_string()),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn api_key_alone_falls_back_to_the_default_endpoint_and_model() {
        let config = parse_config("[llm]\napi_key = \"k\"\n").unwrap();

        assert_eq!(
            config,
            LlmConfig {
                base_url: DEFAULT_BASE_URL.to_string(),
                api_key: "k".to_string(),
                model: DEFAULT_MODEL.to_string(),
            }
        );
    }

    #[test]
    fn base_url_and_model_can_be_overridden() {
        let text =
            "[llm]\nbase_url = \"http://127.0.0.1:9999/v1\"\napi_key = \"k\"\nmodel = \"other\"\n";

        let config = parse_config(text).unwrap();

        assert_eq!(config.base_url, "http://127.0.0.1:9999/v1");
        assert_eq!(config.model, "other");
    }

    #[test]
    fn missing_api_key_is_reported_by_name() {
        let error = parse_config("[llm]\nmodel = \"m\"\n").unwrap_err();

        assert_eq!(error, "配置缺少 llm.api_key");
    }

    #[test]
    fn blank_api_key_is_treated_as_missing() {
        let error = parse_config("[llm]\napi_key = \"  \"\n").unwrap_err();

        assert_eq!(error, "配置缺少 llm.api_key");
    }

    #[test]
    fn invalid_toml_is_reported_as_such() {
        let error = parse_config("[llm\n").unwrap_err();

        assert!(error.starts_with("配置文件不是合法的 TOML"), "{error}");
    }

    #[test]
    fn syntax_errors_report_position_without_echoing_the_source_line() {
        // 出错的那一行可能就是 api_key，错误信息里不能把 key 原样带出来。
        let text = "[llm]\nmodel = \"m\"\napi_key = \"top-secret\",,\n";

        let error = parse_config(text).unwrap_err();

        assert!(!error.contains("top-secret"), "{error}");
        assert!(error.contains("第 3 行"), "{error}");
    }

    #[test]
    fn type_errors_do_not_echo_the_value_either() {
        // 纯数字的 key 漏了引号，或者把 key 错写成了 llm 的值：
        // serde 的类型错误会把配置里的值格式化进 message。
        let cases = [
            (
                "[llm]\napi_key = 1234567890\n",
                "1234567890",
                "第 2 行第 11 列",
            ),
            ("llm = \"top-secret\"\n", "top-secret", "第 1 行第 7 列"),
        ];
        for (text, secret, position) in cases {
            let error = parse_config(text).unwrap_err();

            assert!(!error.contains(secret), "{error}");
            assert!(error.contains(position), "{error}");
        }
    }

    #[test]
    fn unterminated_key_string_is_not_echoed_either() {
        // 出错的 token 就是 key 本身（引号没闭合）：解析器的信息不能把它带出来。
        let error = parse_config("[llm]\napi_key = \"top-secret\n").unwrap_err();

        assert!(!error.contains("top-secret"), "{error}");
    }

    #[test]
    fn missing_llm_section_is_said_so_instead_of_blaming_line_one() {
        // 第一次用的人往往先建了一个空文件，或者把段名拼错。
        for text in ["", "# 还没填\n", "[lmm]\napi_key = \"k\"\n"] {
            let error = parse_config(text).unwrap_err();

            assert!(error.contains("缺少 [llm] 段"), "{text:?}: {error}");
            assert!(!error.contains("第 1 行"), "{text:?}: {error}");
        }
    }

    #[test]
    fn debug_output_masks_the_api_key() {
        let config = parse_config("[llm]\napi_key = \"top-secret\"\n").unwrap();

        let rendered = format!("{config:?}");

        assert!(!rendered.contains("top-secret"), "{rendered}");
        assert!(rendered.contains(DEFAULT_MODEL), "{rendered}");
    }
}
