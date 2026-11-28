use std::{
    fs,
    io::{self, Read, Write},
    os::unix::fs::{DirBuilderExt, OpenOptionsExt},
    path::{Path, PathBuf},
};

/// Length of the secret in hex characters (16 random bytes).
pub const SECRET_LEN: usize = 32;

pub struct Secret {
    pub path: PathBuf,
    pub value: String,
    pub created: bool,
}

/// Compare without an early exit, so a wrong secret leaks no prefix length.
pub fn ct_eq(a: &str, b: &str) -> bool {
    if a.len() != b.len() {
        return false;
    }
    a.bytes()
        .zip(b.bytes())
        .fold(0u8, |acc, (x, y)| acc | (x ^ y))
        == 0
}

/// Read `dir/secret`, creating the directory (0700) and a fresh secret (0600) if absent.
pub fn load_or_create(dir: &Path) -> io::Result<Secret> {
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(dir)?;
    let path = dir.join("secret");

    let value = match fs::read_to_string(&path) {
        Ok(existing) if !existing.trim().is_empty() => existing.trim().to_string(),
        Ok(_) => {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "secret file is empty",
            ))
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            let value = random_hex()?;
            match fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(&path)
            {
                Ok(mut file) => {
                    file.write_all(value.as_bytes())?;
                    return Ok(Secret {
                        path,
                        value,
                        created: true,
                    });
                }
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
                    let existing = fs::read_to_string(&path)?;
                    existing.trim().to_string()
                }
                Err(error) => return Err(error),
            }
        }
        Err(error) => return Err(error),
    };

    Ok(Secret {
        path,
        value,
        created: false,
    })
}

fn random_hex() -> io::Result<String> {
    // shortcut: /dev/urandom instead of a getrandom dependency, Linux-only (the target).
    let mut bytes = [0u8; SECRET_LEN / 2];
    fs::File::open("/dev/urandom")?.read_exact(&mut bytes)?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn compare_is_exact() {
        assert!(ct_eq("abc123", "abc123"));
        assert!(!ct_eq("abc123", "abc124"));
        assert!(!ct_eq("abc123", "abc12"));
        assert!(!ct_eq("", "a"));
        assert!(ct_eq("", ""));
    }

    #[test]
    fn creates_a_0600_secret_once() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("sunbird-mcp");

        let first = load_or_create(&dir).unwrap();
        assert!(first.created);
        assert_eq!(first.value.len(), SECRET_LEN);
        assert!(first.value.chars().all(|c| c.is_ascii_hexdigit()));
        assert_eq!(
            fs::metadata(&first.path).unwrap().permissions().mode() & 0o777,
            0o600
        );
        assert_eq!(
            fs::metadata(&dir).unwrap().permissions().mode() & 0o777,
            0o700
        );

        let second = load_or_create(&dir).unwrap();
        assert!(!second.created);
        assert_eq!(second.value, first.value);
    }
}
