use std::path::PathBuf;

#[derive(Debug, PartialEq)]
pub struct Options {
    pub port: u16,
    pub open_browser: bool,
    /// 配置文件路径；None 表示用默认位置。
    pub config_path: Option<PathBuf>,
}

/// 解析命令行参数；出错时返回可以直接展示给用户的说明。
pub fn parse(args: impl IntoIterator<Item = String>) -> Result<Options, String> {
    let mut options = Options {
        port: 8787,
        open_browser: true,
        config_path: None,
    };
    let mut args = args.into_iter();
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--no-open" => options.open_browser = false,
            "--config" => {
                let value = args.next().ok_or("--config 需要一个文件路径")?;
                options.config_path = Some(PathBuf::from(value));
            }
            "--port" => {
                let value = args.next().ok_or("--port 需要一个端口号")?;
                options.port = value.parse().map_err(|_| format!("端口无效：{value}"))?;
            }
            other => return Err(format!("未知参数：{other}")),
        }
    }
    Ok(options)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_to_port_8787_and_opening_the_browser() {
        let options = parse([]).unwrap();

        assert_eq!(options.port, 8787);
        assert!(options.open_browser);
    }

    #[test]
    fn no_open_disables_opening_the_browser() {
        let options = parse(["--no-open"].map(String::from)).unwrap();

        assert!(!options.open_browser);
    }

    #[test]
    fn port_flag_overrides_the_default_port() {
        let options = parse(["--port", "9000"].map(String::from)).unwrap();

        assert_eq!(options.port, 9000);
    }

    #[test]
    fn port_flag_rejects_a_value_that_is_not_a_port_number() {
        let result = parse(["--port", "abc"].map(String::from));

        assert_eq!(result.unwrap_err(), "端口无效：abc");
    }

    #[test]
    fn port_flag_requires_a_value() {
        let result = parse(["--port"].map(String::from));

        assert_eq!(result.unwrap_err(), "--port 需要一个端口号");
    }

    #[test]
    fn rejects_unknown_arguments() {
        let result = parse(["--bogus"].map(String::from));

        assert_eq!(result.unwrap_err(), "未知参数：--bogus");
    }

    #[test]
    fn config_flag_sets_the_config_file_path() {
        let options = parse(["--config", "peruse.toml"].map(String::from)).unwrap();

        assert_eq!(options.config_path, Some(PathBuf::from("peruse.toml")));
    }

    #[test]
    fn config_flag_requires_a_value() {
        let result = parse(["--config"].map(String::from));

        assert_eq!(result.unwrap_err(), "--config 需要一个文件路径");
    }
}
