//! Local SQLite store for Lemon Hub Mobile:
//! - Key-value settings (endpoints, device token, instanceId)
//! - Pinned offline files index (for viewing downloaded files without network/Tailscale)
//! - Offline upload outbox (queued local files waiting for LAN or Tailscale)

use rusqlite::{params, Connection, Result};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::Mutex;

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PinnedFileRecord {
    pub asset_id: String,
    pub filename: String,
    pub mime_type: String,
    pub local_path: String,
    pub size_bytes: i64,
    pub pinned_at: i64,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct UploadOutboxItem {
    pub id: String,
    pub local_path: String,
    pub filename: String,
    pub folder_path: String,
    pub created_at: i64,
}

pub struct Store {
    conn: Mutex<Connection>,
}

impl Store {
    pub fn open<P: AsRef<Path>>(path: P) -> Result<Self> {
        let conn = Connection::open(path)?;
        conn.execute_batch(
            "
            CREATE TABLE IF NOT EXISTS kv (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS pinned_files (
                asset_id TEXT PRIMARY KEY,
                filename TEXT NOT NULL,
                mime_type TEXT NOT NULL,
                local_path TEXT NOT NULL,
                size_bytes INTEGER NOT NULL,
                pinned_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS upload_outbox (
                id TEXT PRIMARY KEY,
                local_path TEXT NOT NULL,
                filename TEXT NOT NULL,
                folder_path TEXT NOT NULL,
                created_at INTEGER NOT NULL
            );
            ",
        )?;
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    pub fn kv_get(&self, key: &str) -> Result<Option<String>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare("SELECT value FROM kv WHERE key = ?1")?;
        let mut rows = stmt.query(params![key])?;
        if let Some(row) = rows.next()? {
            Ok(Some(row.get(0)?))
        } else {
            Ok(None)
        }
    }

    pub fn kv_set(&self, key: &str, value: &str) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO kv (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )?;
        Ok(())
    }

    pub fn pin_file(&self, rec: &PinnedFileRecord) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO pinned_files (asset_id, filename, mime_type, local_path, size_bytes, pinned_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(asset_id) DO UPDATE SET
                filename = excluded.filename,
                mime_type = excluded.mime_type,
                local_path = excluded.local_path,
                size_bytes = excluded.size_bytes,
                pinned_at = excluded.pinned_at",
            params![
                rec.asset_id,
                rec.filename,
                rec.mime_type,
                rec.local_path,
                rec.size_bytes,
                rec.pinned_at
            ],
        )?;
        Ok(())
    }

    pub fn list_pinned(&self) -> Result<Vec<PinnedFileRecord>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT asset_id, filename, mime_type, local_path, size_bytes, pinned_at
             FROM pinned_files ORDER BY pinned_at DESC",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok(PinnedFileRecord {
                asset_id: row.get(0)?,
                filename: row.get(1)?,
                mime_type: row.get(2)?,
                local_path: row.get(3)?,
                size_bytes: row.get(4)?,
                pinned_at: row.get(5)?,
            })
        })?;
        rows.collect()
    }

    pub fn unpin_file(&self, asset_id: &str) -> Result<usize> {
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM pinned_files WHERE asset_id = ?1", params![asset_id])
    }

    pub fn outbox_push(&self, item: &UploadOutboxItem) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO upload_outbox (id, local_path, filename, folder_path, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(id) DO NOTHING",
            params![
                item.id,
                item.local_path,
                item.filename,
                item.folder_path,
                item.created_at
            ],
        )?;
        Ok(())
    }

    pub fn outbox_list(&self) -> Result<Vec<UploadOutboxItem>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, local_path, filename, folder_path, created_at
             FROM upload_outbox ORDER BY created_at ASC",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok(UploadOutboxItem {
                id: row.get(0)?,
                local_path: row.get(1)?,
                filename: row.get(2)?,
                folder_path: row.get(3)?,
                created_at: row.get(4)?,
            })
        })?;
        rows.collect()
    }

    pub fn outbox_remove(&self, id: &str) -> Result<usize> {
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM upload_outbox WHERE id = ?1", params![id])
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kv_pin_and_outbox_roundtrip() {
        let store = Store::open(":memory:").unwrap();
        store.kv_set("token", "lmh_mob_test").unwrap();
        assert_eq!(store.kv_get("token").unwrap().as_deref(), Some("lmh_mob_test"));

        store
            .pin_file(&PinnedFileRecord {
                asset_id: "a1".into(),
                filename: "report.pdf".into(),
                mime_type: "application/pdf".into(),
                local_path: "/cache/a1.pdf".into(),
                size_bytes: 4096,
                pinned_at: 100,
            })
            .unwrap();
        assert_eq!(store.list_pinned().unwrap().len(), 1);
        store.unpin_file("a1").unwrap();
        assert_eq!(store.list_pinned().unwrap().len(), 0);

        store
            .outbox_push(&UploadOutboxItem {
                id: "u1".into(),
                local_path: "/tmp/photo.jpg".into(),
                filename: "photo.jpg".into(),
                folder_path: "inbox".into(),
                created_at: 200,
            })
            .unwrap();
        assert_eq!(store.outbox_list().unwrap().len(), 1);
        store.outbox_remove("u1").unwrap();
        assert_eq!(store.outbox_list().unwrap().len(), 0);
    }
}
