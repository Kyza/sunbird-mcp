use std::{future::pending, path::PathBuf};

#[tokio::main]
async fn main() -> std::io::Result<()> {
    let mut port = 8787u16;
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--port" => {
                port = match args.next().and_then(|value| value.parse().ok()) {
                    Some(port) => port,
                    None => {
                        eprintln!("--port needs a number");
                        std::process::exit(2);
                    }
                }
            }
            "-h" | "--help" => {
                println!("usage: sunbird-mcp [--port N]  (default 8787)");
                return Ok(());
            }
            other => {
                eprintln!("unknown argument: {other}");
                std::process::exit(2);
            }
        }
    }

    let (addr, secret) = sunbird_mcp::server::start(port, config_dir()).await?;
    if secret.created {
        println!(
            "created {} (0600). Paste this into the Sunbird plugin's bridge secret:",
            secret.path.display()
        );
        println!("{}", secret.value);
    }
    println!("sunbird-mcp listening on http://{addr}/mcp");
    pending::<()>().await;
    Ok(())
}

fn config_dir() -> PathBuf {
    std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".config")))
        .unwrap_or_else(|| PathBuf::from("."))
        .join("sunbird-mcp")
}
