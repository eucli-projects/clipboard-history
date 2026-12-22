//! 侧车启动参数解析：严格遵循 `CLI > Env > 默认值`。
//!
//! 所有显式传入的非法值一律快速失败，绝不静默回落。

use std::env;
use std::path::PathBuf;

pub const ENV_DATA_DIR: &str = "FW_APP_DATA_DIR";
pub const ENV_SESSION_TOKEN: &str = "FW_APP_SESSION_TOKEN";
pub const ENV_PORT: &str = "FW_APP_PORT";
pub const ENV_IMAGE_PORT: &str = "FW_APP_IMAGE_PORT";
pub const ENV_DISABLE_OS_MONITOR: &str = "CLIPBOARD_HISTORY_DISABLE_OS_MONITOR";
pub const MIN_USABLE_PORT: u16 = 1024;

#[derive(Debug, PartialEq, Eq)]
pub struct BackendConfig {
    pub data_dir: PathBuf,
    pub token: String,
    pub port: u16,
    pub image_port: u16,
    pub disable_os_monitor: bool,
}

#[derive(Default)]
struct CliOverrides {
    data_dir: Option<PathBuf>,
    token: Option<String>,
    port: Option<u16>,
    image_port: Option<u16>,
    disable_os_monitor: Option<bool>,
}

impl BackendConfig {
    pub fn from_env_and_args() -> Result<Self, String> {
        let args: Vec<String> = env::args().skip(1).collect();
        resolve_from(|key| env::var(key).ok(), &args)
    }
}

pub fn resolve_from<F>(env_lookup: F, cli_args: &[String]) -> Result<BackendConfig, String>
where
    F: Fn(&str) -> Option<String>,
{
    let cli = parse_cli_args(cli_args)?;

    let env_data_dir = read_non_empty_env(&env_lookup, ENV_DATA_DIR).map(PathBuf::from);
    let env_token = read_non_empty_env(&env_lookup, ENV_SESSION_TOKEN);
    let env_port = match read_non_empty_env(&env_lookup, ENV_PORT) {
        Some(raw) => Some(parse_port_str(&raw, ENV_PORT)?),
        None => None,
    };
    let env_image_port = match read_non_empty_env(&env_lookup, ENV_IMAGE_PORT) {
        Some(raw) => Some(parse_port_str(&raw, ENV_IMAGE_PORT)?),
        None => None,
    };
    let env_disable_monitor = monitor_disabled_value(env_lookup(ENV_DISABLE_OS_MONITOR).as_deref());

    let data_dir = cli
        .data_dir
        .or(env_data_dir)
        .ok_or_else(|| format!("{ENV_DATA_DIR} 或 -data-dir 未设置"))?;
    let token = cli
        .token
        .or(env_token)
        .ok_or_else(|| format!("{ENV_SESSION_TOKEN} 或 -token 未设置"))?;
    let port = cli.port.or(env_port).unwrap_or(0);
    let image_port = cli.image_port.or(env_image_port).unwrap_or(0);
    let disable_os_monitor = cli.disable_os_monitor.unwrap_or(env_disable_monitor);

    Ok(BackendConfig {
        data_dir,
        token,
        port,
        image_port,
        disable_os_monitor,
    })
}

fn read_non_empty_env<F>(env_lookup: &F, key: &str) -> Option<String>
where
    F: Fn(&str) -> Option<String>,
{
    env_lookup(key)
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

fn parse_cli_args(args: &[String]) -> Result<CliOverrides, String> {
    let mut out = CliOverrides::default();
    let mut i = 0;
    while i < args.len() {
        apply_cli_token(args, &mut i, &mut out)?;
        i += 1;
    }
    Ok(out)
}

fn apply_cli_token(args: &[String], index: &mut usize, out: &mut CliOverrides) -> Result<(), String> {
    let token = args[*index].as_str();
    let normalized = token.strip_prefix("--").or_else(|| token.strip_prefix('-'));
    let Some(body) = normalized else {
        return Err(format!("未知参数: {token}"));
    };

    let (name, inline_value) = match body.split_once('=') {
        Some((flag, value)) => (flag, Some(value)),
        None => (body, None),
    };

    match name {
        "data-dir" => {
            let raw = take_value(args, index, token, inline_value)?;
            out.data_dir = Some(validate_non_empty_path(raw, "-data-dir")?);
        }
        "token" => {
            let raw = take_value(args, index, token, inline_value)?;
            out.token = Some(validate_non_empty_string(raw, "-token")?);
        }
        "port" => {
            let raw = take_value(args, index, token, inline_value)?;
            out.port = Some(parse_port_str(raw, "-port")?);
        }
        "image-port" => {
            let raw = take_value(args, index, token, inline_value)?;
            out.image_port = Some(parse_port_str(raw, "-image-port")?);
        }
        "disable-os-monitor" => {
            out.disable_os_monitor = Some(parse_bool_flag(inline_value, token)?);
        }
        _ => return Err(format!("未知参数: {token}")),
    }
    Ok(())
}

fn take_value<'a>(
    args: &'a [String],
    index: &mut usize,
    flag: &str,
    inline_value: Option<&'a str>,
) -> Result<&'a str, String> {
    if let Some(value) = inline_value {
        return Ok(value);
    }
    let next = *index + 1;
    if next >= args.len() {
        return Err(format!("参数 {flag} 缺少取值"));
    }
    *index = next;
    Ok(args[next].as_str())
}

fn validate_non_empty_path(raw: &str, label: &str) -> Result<PathBuf, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(format!("{label} 不能为空"));
    }
    Ok(PathBuf::from(trimmed))
}

fn validate_non_empty_string(raw: &str, label: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(format!("{label} 不能为空"));
    }
    Ok(trimmed.to_string())
}

fn parse_port_str(raw: &str, label: &str) -> Result<u16, String> {
    let trimmed = raw.trim();
    let port = trimmed
        .parse::<u16>()
        .map_err(|_| format!("{label} {raw:?} 不是合法端口（0 或 {MIN_USABLE_PORT}-65535）"))?;
    if port != 0 && port < MIN_USABLE_PORT {
        return Err(format!(
            "{label} {port} 不合法：必须为 0 或 {MIN_USABLE_PORT}-65535"
        ));
    }
    Ok(port)
}

fn parse_bool_flag(inline_value: Option<&str>, flag: &str) -> Result<bool, String> {
    match inline_value.map(str::trim) {
        None | Some("1") | Some("true") => Ok(true),
        Some("0") | Some("false") => Ok(false),
        Some(other) => Err(format!("参数 {flag} 的布尔取值不合法: {other:?}")),
    }
}

/// 隔离沙箱开关：环境变量显式设置为 1 时跳过 OS 剪贴板轮询，避免测试触碰宿主机真实剪贴板。
/// 未设置或取其他值时保持原有的轮询行为。
pub fn monitor_disabled_value(value: Option<&str>) -> bool {
    value.map(str::trim) == Some("1")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_explicit_one_disables_os_monitor() {
        assert!(monitor_disabled_value(Some("1")));
        assert!(monitor_disabled_value(Some(" 1 ")));
        assert!(!monitor_disabled_value(Some("0")));
        assert!(!monitor_disabled_value(Some("true")));
        assert!(!monitor_disabled_value(Some("")));
        assert!(!monitor_disabled_value(None));
    }

    #[test]
    fn env_only_config_resolves_defaults() {
        let cfg = resolve_from(
            |key| match key {
                ENV_DATA_DIR => Some("/tmp/ch-env".to_string()),
                ENV_SESSION_TOKEN => Some("tok-env".to_string()),
                ENV_PORT => Some("23456".to_string()),
                ENV_DISABLE_OS_MONITOR => Some("1".to_string()),
                _ => None,
            },
            &[],
        )
        .expect("env config should resolve");

        assert_eq!(
            cfg,
            BackendConfig {
                data_dir: PathBuf::from("/tmp/ch-env"),
                token: "tok-env".to_string(),
                port: 23456,
                image_port: 0,
                disable_os_monitor: true,
            }
        );
    }

    #[test]
    fn cli_overrides_env_for_all_fields() {
        let args: Vec<String> = [
            "-data-dir",
            "/tmp/ch-cli",
            "--token=tok-cli",
            "-port",
            "24567",
            "--image-port=24568",
            "-disable-os-monitor=0",
        ]
        .iter()
        .map(|s| s.to_string())
        .collect();

        let cfg = resolve_from(
            |key| match key {
                ENV_DATA_DIR => Some("/tmp/ch-env".to_string()),
                ENV_SESSION_TOKEN => Some("tok-env".to_string()),
                ENV_PORT => Some("23456".to_string()),
                ENV_IMAGE_PORT => Some("23457".to_string()),
                ENV_DISABLE_OS_MONITOR => Some("1".to_string()),
                _ => None,
            },
            &args,
        )
        .expect("cli should override env");

        assert_eq!(
            cfg,
            BackendConfig {
                data_dir: PathBuf::from("/tmp/ch-cli"),
                token: "tok-cli".to_string(),
                port: 24567,
                image_port: 24568,
                disable_os_monitor: false,
            }
        );
    }

    #[test]
    fn rejects_missing_required_fields_and_invalid_ports() {
        assert!(resolve_from(|_| None, &[]).is_err());
        assert!(resolve_from(
            |key| match key {
                ENV_DATA_DIR => Some("/tmp/ch".to_string()),
                ENV_SESSION_TOKEN => Some("tok".to_string()),
                ENV_PORT => Some("80".to_string()),
                _ => None,
            },
            &[],
        )
        .is_err());
        assert!(resolve_from(
            |key| match key {
                ENV_DATA_DIR => Some("/tmp/ch".to_string()),
                ENV_SESSION_TOKEN => Some("tok".to_string()),
                _ => None,
            },
            &["-port".to_string(), "not-a-port".to_string()],
        )
        .is_err());
    }

    #[test]
    fn rejects_unknown_or_incomplete_cli_flags() {
        let base_env = |key: &str| match key {
            ENV_DATA_DIR => Some("/tmp/ch".to_string()),
            ENV_SESSION_TOKEN => Some("tok".to_string()),
            _ => None,
        };
        assert!(resolve_from(base_env, &["--unknown".to_string()]).is_err());
        assert!(resolve_from(base_env, &["-port".to_string()]).is_err());
        assert!(resolve_from(base_env, &["positional".to_string()]).is_err());
    }
}
