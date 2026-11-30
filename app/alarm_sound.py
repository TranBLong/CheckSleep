"""Quản lý âm thanh cảnh báo riêng của từng tài khoản."""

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
    folder = Path(current_app.instance_path) / "uploads" / "alarms"
    folder.mkdir(parents=True, exist_ok=True)
    return folder


def _owned_file(user_id: int, relative_path: str | None) -> Path | None:
    if not relative_path:
        return None
    relative = Path(relative_path)
    if relative.parent != Path("alarms"):
        return None
    if relative.stem != str(user_id) or relative.suffix.lower() not in _ALLOWED:
        return None
    root = (Path(current_app.instance_path) / "uploads").resolve()
    path = (root / relative).resolve()
    if root not in path.parents or not path.is_file():
        return None
    return path


def _config_service() -> ConfigService:
    return current_app.config.get("CONFIG_SERVICE") or ConfigService()


@alarm_sound_bp.post("/api/alarm-sound")
@login_required
def upload_alarm_sound():
    uploaded = request.files.get("file")
    if uploaded is None or not uploaded.filename:
        return jsonify(error="Chưa chọn file âm thanh."), 400

    original_name = uploaded.filename or ""
    extension = Path(original_name).suffix.lower()
    if extension not in _ALLOWED:
        return jsonify(error="Chỉ nhận mp3, wav, ogg, m4a."), 400

    uploaded.seek(0, os.SEEK_END)
    size = uploaded.tell()
    uploaded.seek(0)
    if size <= 0 or size > _MAX_BYTES:
        return jsonify(error="File âm thanh phải có dung lượng tối đa 10 MB."), 400

    user_id = int(current_user.id)
    configs = _config_service()
    row = configs.get_for_user(user_id) or {}
    previous = _owned_file(user_id, row.get("DuongDanAmThanh"))
    relative_path = f"alarms/{user_id}{extension}"
    destination = _upload_dir() / f"{user_id}{extension}"
    uploaded.save(destination)
    configs.set_alarm_sound(user_id, relative_path)
    if previous is not None and previous != destination:
        previous.unlink(missing_ok=True)

    return jsonify(ok=True, name=Path(original_name).name)


@alarm_sound_bp.get("/api/alarm-sound")
@login_required
def stream_alarm_sound():
    row = _config_service().get_for_user(int(current_user.id)) or {}
    path = _owned_file(int(current_user.id), row.get("DuongDanAmThanh"))
    if path is None:
        return jsonify(error="Chưa có âm thanh tùy chọn."), 404
    response = send_file(
        path,
        mimetype=_ALLOWED[path.suffix.lower()],
        conditional=True,
    )
    response.headers["Cache-Control"] = "private, no-store"
    return response


@alarm_sound_bp.delete("/api/alarm-sound")
@login_required
def reset_alarm_sound():
    user_id = int(current_user.id)
    configs = _config_service()
    row = configs.get_for_user(user_id) or {}
    old_file = _owned_file(user_id, row.get("DuongDanAmThanh"))
    configs.set_alarm_sound(user_id, None)
    if old_file is not None:
        old_file.unlink(missing_ok=True)
    return jsonify(ok=True)
