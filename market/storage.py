import json
import math
import os
import tempfile
from pathlib import Path
from threading import Lock
import re
from uuid import uuid4

TOOLS = {
    "horizontalStraightLine": 1, "segment": 2, "fibonacciLine": 2,
    "rectangle": 2, "priceRange": 2, "brush": None, "volumeProfile": 1,
}


class DrawingStore:
    def __init__(self, path):
        self.path = Path(path)
        self.lock = Lock()

    def _read(self):
        if self.path.exists():
            data = json.loads(self.path.read_text())
            if data["version"] != 1:
                raise ValueError("Unsupported drawings file version")
            return data
        return {"version": 1, "symbols": {}}

    def list(self, symbol):
        with self.lock:
            return self._read()["symbols"].get(symbol, [])

    def save(self, symbol, drawing, drawing_id=None):
        name = drawing.get("name")
        points = drawing.get("points")
        if not isinstance(name, str) or name not in TOOLS or not isinstance(points, list):
            raise ValueError("Invalid drawing tool or points")
        count = TOOLS[name]
        if (count is None and not 2 <= len(points) <= 20000) or (
            count is not None and len(points) != count
        ):
            raise ValueError("Invalid number of drawing points")
        anchors = []
        for point in points:
            if not isinstance(point, dict):
                raise ValueError("Invalid drawing point")
            timestamp, value = point.get("timestamp"), point.get("value")
            if type(timestamp) is not int or not 0 < timestamp < 4102444800000:
                raise ValueError("Timestamp must be a positive integer in milliseconds")
            if type(value) not in (int, float) or not -1e12 <= value <= 1e12 or not math.isfinite(value):
                raise ValueError("Price must be finite")
            anchors.append({"timestamp": timestamp, "value": value})

        identifier = drawing_id or drawing.get("id", str(uuid4()))
        if not isinstance(identifier, str) or not re.fullmatch(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}", identifier):
            raise ValueError("Invalid drawing ID")
        entry = {"id": identifier, "name": name, "points": anchors}
        label = drawing.get("label")
        if label is not None:
            if not isinstance(label, str) or len(label.strip()) > 100:
                raise ValueError("Drawing label must be at most 100 characters")
            if label.strip():
                entry["label"] = label.strip()
        style = drawing.get("style")
        if style is not None:
            if not isinstance(style, dict):
                raise ValueError("Invalid drawing style")
            color, size = style.get("color"), style.get("size")
            if not isinstance(color, str) or not re.fullmatch(r"#[0-9a-fA-F]{6}", color):
                raise ValueError("Drawing color must be a hex color")
            if type(size) is not int or not 1 <= size <= 8:
                raise ValueError("Drawing thickness must be from 1 to 8")
            entry["style"] = {"color": color, "size": size}
        with self.lock:
            data = self._read()
            entries = data["symbols"].setdefault(symbol, [])
            if drawing_id:
                for index, existing in enumerate(entries):
                    if existing["id"] == drawing_id:
                        entries[index] = entry
                        break
                else:
                    raise KeyError(drawing_id)
            else:
                if any(existing["id"] == identifier for existing in entries):
                    raise FileExistsError("Drawing ID already exists")
                entries.append(entry)
            self._write(data)
        return entry

    def delete(self, symbol, drawing_id):
        with self.lock:
            data = self._read()
            entries = data["symbols"].get(symbol, [])
            remaining = [entry for entry in entries if entry["id"] != drawing_id]
            if len(remaining) == len(entries):
                raise KeyError(drawing_id)
            data["symbols"][symbol] = remaining
            self._write(data)

    def _write(self, data):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(
            mode="w", dir=self.path.parent, delete=False, encoding="utf-8"
        ) as handle:
            temporary = Path(handle.name)
            try:
                json.dump(data, handle, indent=2, allow_nan=False)
                handle.write("\n")
                handle.flush()
                os.fsync(handle.fileno())
                os.replace(temporary, self.path)
            finally:
                temporary.unlink(missing_ok=True)
