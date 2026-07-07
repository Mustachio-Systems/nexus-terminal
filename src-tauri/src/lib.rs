mod ollama;

use portable_pty::{
    CommandBuilder, MasterPty, NativePtySystem, PtySize, PtySystem,
};
use std::{
    collections::HashMap,
    io::{Read, Write},
    sync::{Arc, Mutex},
    thread,
};
use tauri::{
    ipc::Channel,
    State,
};

const DEFAULT_ROWS: u16 = 30;
const DEFAULT_COLS: u16 = 120;

type TerminalSessions = Arc<Mutex<HashMap<String, TerminalSession>>>;

struct TerminalSession {
    writer: Box<dyn Write + Send>,
    master: Box<dyn MasterPty + Send>,
}

struct AppState {
    sessions: TerminalSessions,
}

#[derive(Clone, serde::Serialize)]
struct TerminalOutput {
    data: String,
}

#[tauri::command]
fn start_terminal(
    state: State<AppState>,
    session_id: String,
    shell: Option<String>,
    output: Channel<TerminalOutput>,
) -> Result<(), String> {
    let mut sessions = state
        .sessions
        .lock()
        .map_err(|_| "Could not access terminal session manager.".to_string())?;

    if sessions.contains_key(&session_id) {
        return Ok(());
    }

    let pty_system = NativePtySystem::default();

    let pair = pty_system
        .openpty(PtySize {
            rows: DEFAULT_ROWS,
            cols: DEFAULT_COLS,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|error| format!("Could not create PTY: {error}"))?;

    let shell_path = shell.unwrap_or_else(|| {
        std::env::var("SHELL").unwrap_or_else(|_| "/usr/bin/bash".to_string())
    });

    let is_fish = shell_path.ends_with("/fish");

    let mut command = CommandBuilder::new(shell_path);

    command.env("TERM", "xterm-256color");
    command.env("COLORTERM", "truecolor");
    command.env("NEXUS_TERMINAL", "1");

    if is_fish {
        // Hide Fish's normal welcome greeting inside NEXUS only.
        command.env("fish_greeting", "");

        /*
        * NEXUS does not yet answer every advanced terminal query Fish can make.
        * This prevents Fish from pausing or showing the compatibility warning.
        */
        command.arg("--features");
        command.arg("no-query-term");
    }

    let _child = pair
        .slave
        .spawn_command(command)
        .map_err(|error| format!("Could not start shell: {error}"))?;

    drop(pair.slave);

    let mut reader = pair
        .master
        .try_clone_reader()
        .map_err(|error| format!("Could not create PTY reader: {error}"))?;

    let writer = pair
        .master
        .take_writer()
        .map_err(|error| format!("Could not create PTY writer: {error}"))?;

    thread::spawn(move || {
        let mut buffer: [u8; 8192] = [0; 8192];

        loop {
            match reader.read(&mut buffer) {
                Ok(0) => {
                    break;
                }

                Ok(bytes_read) => {
                    let data = String::from_utf8_lossy(&buffer[..bytes_read])
                        .to_string();

                    let _ = output.send(TerminalOutput { data });
                }

                Err(error) => {
                    eprintln!("[NEXUS] PTY reader stopped: {error}");
                    break;
                }
            }
        }
    });

    sessions.insert(
        session_id,
        TerminalSession {
            writer,
            master: pair.master,
        },
    );

    Ok(())
}

#[tauri::command]
fn write_terminal(
    state: State<AppState>,
    session_id: String,
    data: String,
) -> Result<(), String> {
    let mut sessions = state
        .sessions
        .lock()
        .map_err(|_| "Could not access terminal session manager.".to_string())?;

    let session = sessions
        .get_mut(&session_id)
        .ok_or_else(|| "Terminal session does not exist.".to_string())?;

    
    session
        .writer
        .write_all(data.as_bytes())
        .map_err(|error| format!("Could not send terminal input: {error}"))?;

    session
        .writer
        .flush()
        .map_err(|error| format!("Could not flush terminal input: {error}"))?;

    Ok(())
}

#[tauri::command]
fn resize_terminal(
    state: State<AppState>,
    session_id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    let sessions = state
        .sessions
        .lock()
        .map_err(|_| "Could not access terminal session manager.".to_string())?;

    let session = sessions
        .get(&session_id)
        .ok_or_else(|| "Terminal session does not exist.".to_string())?;

    session
        .master
        .resize(PtySize {
            rows: rows.max(1),
            cols: cols.max(1),
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|error| format!("Could not resize terminal: {error}"))?;

    Ok(())
}

#[tauri::command]
fn close_terminal(
    state: State<AppState>,
    session_id: String,
) -> Result<(), String> {
    let mut sessions = state
        .sessions
        .lock()
        .map_err(|_| "Could not access terminal session manager.".to_string())?;

    sessions.remove(&session_id);

    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_clipboard_manager::init())
        .manage(AppState {
            sessions: Arc::new(Mutex::new(HashMap::new())),
        })
        .invoke_handler(tauri::generate_handler![
            start_terminal,
            write_terminal,
            resize_terminal,
            close_terminal,
            ollama::ollama_models,
            ollama::stream_ollama_learn,
            ollama::stream_atlas_conversation,
            ollama::atlas_ollama_status
        ])
        .run(tauri::generate_context!())
        .expect("Error while running NEXUS Terminal");
}