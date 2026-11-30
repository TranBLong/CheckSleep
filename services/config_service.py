"""SQL-backed user configuration operations."""

from config import DEFAULT_DRIVER_CONFIG
from services._database import transaction


class ConfigService:
    def __init__(self, connection_factory=None):
        self._connection_factory = connection_factory

    def create_default(self, user_id: int, connection=None) -> None:
        values = DEFAULT_DRIVER_CONFIG
        if connection is not None:
            self._insert_default(connection.cursor(), user_id, values)
            return
        with transaction(self._connection_factory) as conn:
            self._insert_default(conn.cursor(), user_id, values)

    def get_for_user(self, user_id: int) -> dict | None:
        with transaction(self._connection_factory) as conn:
            cursor = conn.cursor()
            cursor.execute(
                """
                SELECT MaND, NguongEAR, NguongMAR, NguongPERCLOS,
                       NguongGatPitch, SoKhungHinhLienTiep, ThoiGianHaMuc,
                       LoaiCanhBao, LuuHinhMinhHoa
                FROM dbo.CauHinh
                WHERE MaND = ?
                """,
                user_id,
            )
            row = cursor.fetchone()
            if row is None:
                return None
            return {
                column[0]: value
                for column, value in zip(cursor.description, row)
            }

    def list_alarm_sounds(self, user_id: int) -> list[dict]:
        with transaction(self._connection_factory) as conn:
            cursor = conn.cursor()
            cursor.execute(
                """
                SELECT MaAmThanh, TenHienThi, DuongDan, DangChon
                FROM dbo.AmThanhCanhBao
                WHERE MaND = ?
                ORDER BY MaAmThanh DESC
                """,
                user_id,
            )
            return [
                {
                    "id": row[0],
                    "name": row[1],
                    "path": row[2],
                    "selected": bool(row[3]),
                }
                for row in cursor.fetchall()
            ]

    def add_alarm_sound(
        self, user_id: int, name: str, extension: str
    ) -> tuple[int, str]:
        with transaction(self._connection_factory) as conn:
            cursor = conn.cursor()
            cursor.execute(
                "SELECT COUNT(*) FROM dbo.AmThanhCanhBao WHERE MaND = ?",
                user_id,
            )
            if cursor.fetchone()[0] >= 10:
                raise ValueError("Mỗi tài khoản chỉ lưu tối đa 10 âm thanh.")
            cursor.execute(
                """
                INSERT INTO dbo.AmThanhCanhBao
                    (MaND, TenHienThi, DuongDan, DangChon)
                OUTPUT INSERTED.MaAmThanh
                VALUES (?, ?, N'', 0)
                """,
                user_id,
                name[:120],
            )
            sound_id = int(cursor.fetchone()[0])
            relative_path = f"alarms/{user_id}/{sound_id}{extension}"
            cursor.execute(
                """
                UPDATE dbo.AmThanhCanhBao
                SET DuongDan = ?
                WHERE MaAmThanh = ? AND MaND = ?
                """,
                relative_path,
                sound_id,
                user_id,
            )
            return sound_id, relative_path

    def select_alarm_sound(self, user_id: int, sound_id: int) -> bool:
        with transaction(self._connection_factory) as conn:
            cursor = conn.cursor()
            cursor.execute(
                """
                SELECT 1
                FROM dbo.AmThanhCanhBao WITH (UPDLOCK, HOLDLOCK)
                WHERE MaAmThanh = ? AND MaND = ?
                """,
                sound_id,
                user_id,
            )
            if cursor.fetchone() is None:
                return False
            cursor.execute(
                "UPDATE dbo.AmThanhCanhBao SET DangChon = 0 WHERE MaND = ?",
                user_id,
            )
            cursor.execute(
                """
                UPDATE dbo.AmThanhCanhBao
                SET DangChon = 1
                WHERE MaAmThanh = ? AND MaND = ?
                """,
                sound_id,
                user_id,
            )
            return cursor.rowcount == 1

    def clear_alarm_selection(self, user_id: int) -> None:
        with transaction(self._connection_factory) as conn:
            conn.cursor().execute(
                "UPDATE dbo.AmThanhCanhBao SET DangChon = 0 WHERE MaND = ?",
                user_id,
            )

    def delete_alarm_sound(self, user_id: int, sound_id: int) -> str | None:
        with transaction(self._connection_factory) as conn:
            cursor = conn.cursor()
            cursor.execute(
                """
                DELETE FROM dbo.AmThanhCanhBao
                OUTPUT DELETED.DuongDan
                WHERE MaAmThanh = ? AND MaND = ?
                """,
                sound_id,
                user_id,
            )
            row = cursor.fetchone()
            return None if row is None else row[0]

    @staticmethod
    def _insert_default(cursor, user_id: int, values: dict) -> None:
        cursor.execute(
            """
            INSERT INTO dbo.CauHinh (
                MaND, NguongEAR, NguongMAR, NguongPERCLOS,
                NguongGatPitch, SoKhungHinhLienTiep, ThoiGianHaMuc,
                LoaiCanhBao, LuuHinhMinhHoa
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            user_id,
            values["NguongEAR"],
            values["NguongMAR"],
            values["NguongPERCLOS"],
            values["NguongGatPitch"],
            values["SoKhungHinhLienTiep"],
            values["ThoiGianHaMuc"],
            values["LoaiCanhBao"],
            values["LuuHinhMinhHoa"],
        )
