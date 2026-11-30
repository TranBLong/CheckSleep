"""Quản lý danh sách âm thanh cảnh báo riêng của từng tài khoản."""

import os
from pathlib import Path

from flask import Blueprint, current_app, jsonify, request, send_file
from flask_login import current_user, login_required

from services.config_service import ConfigService

alarm_sound_bp = Blueprint("alarm_sound", __name__)

_ALLOWED = {
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
    ".ogg": "audio/ogg",
    ".m4a": "audio/mp4",
}
_MAX_BYTES = 10 * 1024 * 1024


def _upload_dir() -> Path:
    folder = Path(current_app.instance_path) / "uploads"
    folder.mkdir(parents=True, exist_ok=True)
    return folder


def _owned_file(user_id: int, relative_path: str | None) -> Path | None:
    if not relative_path:
        return None
    relative = Path(relative_path)
    parts = relative.parts
    if relative.suffix.lower() not in _ALLOWED or not parts or parts[0] != "alarms":
        return None
    legacy = len(parts) == 2 and Path(parts[1]).stem == str(user_id)
    owned = (
        len(parts) == 3
        and parts[1] == str(user_id)
        and Path(parts[2]).stem.isdigit()
    )
    if not legacy and not owned:
        return None
    root = (Path(current_app.instance_path) / "uploads").resolve()
    path = (root / relative).resolve()
    if root not in path.parents or not path.is_file():
        return None
    return path


def _config_service() -> ConfigService:
    return current_app.config.get("CONFIG_SERVICE") or ConfigService()


def _display_name(filename: str) -> str:
    return Path(filename.replace("\\", "/")).name[:120]


@alarm_sound_bp.get("/api/alarm-sounds")
@login_required
def list_alarm_sounds():
    sounds = _config_service().list_alarm_sounds(int(current_user.id))
    return jsonify(
        sounds=[
            {"id": row["id"], "name": row["name"], "selected": row["selected"]}
            for row in sounds
        ]
    )


@alarm_sound_bp.post("/api/alarm-sounds")
@alarm_sound_bp.post("/api/alarm-sound")
@login_required
def upload_alarm_sound():
    uploaded = request.files.get("file")
    if uploaded is None or not uploaded.filename:
        return jsonify(error="Chưa chọn file âm thanh."), 400

    original_name = uploaded.filename
    extension = Path(original_name.replace("\\", "/")).suffix.lower()
    if extension not in _ALLOWED:
        return jsonify(error="Chỉ nhận mp3, wav, ogg, m4a."), 400

    uploaded.seek(0, os.SEEK_END)
    size = uploaded.tell()
    uploaded.seek(0)
    if size <= 0 or size > _MAX_BYTES:
        return jsonify(error="File âm thanh phải có dung lượng tối đa 10 MB."), 400

    user_id = int(current_user.id)
    configs = _config_service()
    name = _display_name(original_name)
    try:
        sound_id, relative_path = configs.add_alarm_sound(
            user_id, name, extension
        )
    except ValueError as exc:
        return jsonify(error=str(exc)), 400

    destination = None
    try:
        destination = _upload_dir() / relative_path
        destination.parent.mkdir(parents=True, exist_ok=True)
        uploaded.save(destination)
        if not configs.select_alarm_sound(user_id, sound_id):
            raise OSError("Không thể chọn âm thanh vừa tải lên.")
    except OSError:
        if destination is not None:
            destination.unlink(missing_ok=True)
        configs.delete_alarm_sound(user_id, sound_id)
        return jsonify(error="Không thể lưu file âm thanh trên máy chủ."), 500

    return jsonify(ok=True, id=sound_id, name=name)


@alarm_sound_bp.post("/api/alarm-sounds/<int:sound_id>/select")
@login_required
def select_alarm_sound(sound_id: int):
    if not _config_service().select_alarm_sound(int(current_user.id), sound_id):
        return jsonify(error="Không tìm thấy âm thanh."), 404
    return jsonify(ok=True)


@alarm_sound_bp.get("/api/alarm-sounds/<int:sound_id>")
@login_required
def stream_one_alarm_sound(sound_id: int):
    user_id = int(current_user.id)
    sound = next(
        (
            row
            for row in _config_service().list_alarm_sounds(user_id)
            if row["id"] == sound_id
        ),
        None,
    )
    path = _owned_file(user_id, None if sound is None else sound["path"])
    if path is None:
        return jsonify(error="Không tìm thấy âm thanh."), 404
    response = send_file(
        path,
        mimetype=_ALLOWED[path.suffix.lower()],
        conditional=True,
    )
    response.headers["Cache-Control"] = "private, no-store"
    return response


@alarm_sound_bp.get("/api/alarm-sound")
@login_required
def stream_selected_alarm_sound():
    user_id = int(current_user.id)
    selected = next(
        (
            row
            for row in _config_service().list_alarm_sounds(user_id)
            if row["selected"]
        ),
        None,
    )
    path = _owned_file(user_id, None if selected is None else selected["path"])
    if path is None:
        return jsonify(error="Chưa chọn âm thanh tùy chọn."), 404
    response = send_file(
        path,
        mimetype=_ALLOWED[path.suffix.lower()],
        conditional=True,
    )
    response.headers["Cache-Control"] = "private, no-store"
    return response


@alarm_sound_bp.post("/api/alarm-sounds/clear-selection")
@login_required
def clear_alarm_selection():
    _config_service().clear_alarm_selection(int(current_user.id))
    return jsonify(ok=True)


@alarm_sound_bp.delete("/api/alarm-sounds/<int:sound_id>")
@login_required
def delete_one_alarm_sound(sound_id: int):
    user_id = int(current_user.id)
    relative_path = _config_service().delete_alarm_sound(user_id, sound_id)
    if relative_path is None:
        return jsonify(error="Không tìm thấy âm thanh."), 404
    path = _owned_file(user_id, relative_path)
    if path is not None:
        path.unlink(missing_ok=True)
    return jsonify(ok=True)


@alarm_sound_bp.delete("/api/alarm-sound")
@login_required
def clear_selected_alarm_sound():
    _config_service().clear_alarm_selection(int(current_user.id))
    return jsonify(ok=True)
