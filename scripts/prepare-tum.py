#!/usr/bin/env python3
"""Pack real Freiburg 1 desk RGB-D frames into Depth Stream's little-endian RDS1 file."""
import argparse
import bisect
import gzip
import io
import json
import math
from pathlib import Path
import struct
import tarfile

from PIL import Image

WIDTH, HEIGHT = 192, 144
INTRINSICS = (525.0, 525.0, 319.5, 239.5)
# TUM recommends the OpenNI/ROS defaults for the registered PNGs.
RGB_DEPTH_LIMIT = 0.032
POSE_GAP_LIMIT = 0.05


def relative_path(name):
    return name.removeprefix("./").partition("/")[2]


def read_members(archive, wanted):
    content = {}
    with tarfile.open(archive, "r|gz") as stream:
        for entry in stream:
            name = relative_path(entry.name)
            if name in wanted and entry.isfile():
                with stream.extractfile(entry) as source:
                    content[name] = source.read()
                if len(content) == len(wanted):
                    return content
    missing = wanted - content.keys()
    raise ValueError("Archive is missing " + ", ".join(sorted(missing)[:8]))


def records(contents, convert):
    rows = [
        line.split()
        for line in contents.decode("utf-8").splitlines()
        if line.strip() and not line.lstrip().startswith("#")
    ]
    return sorted((float(row[0]), convert(row[1:])) for row in rows)


def nearest(rows, timestamps, time):
    index = bisect.bisect_left(timestamps, time)
    candidates = rows[max(0, index - 1):index + 1]
    return min(candidates, key=lambda row: abs(row[0] - time))


def normalized(values):
    scale = math.hypot(*values)
    return [value / scale for value in values]


def slerp(a, b, blend):
    a, b = normalized(a), normalized(b)
    dot = sum(i * j for i, j in zip(a, b))
    if dot < 0:
        dot, b = -dot, [-n for n in b]
    if dot > 0.9995:
        return normalized([(1 - blend) * i + blend * j for i, j in zip(a, b)])
    angle = math.acos(min(1, dot))
    return [
        (math.sin((1 - blend) * angle) * i + math.sin(blend * angle) * j) / math.sin(angle)
        for i, j in zip(a, b)
    ]


def pose_at(rows, times, time):
    index = bisect.bisect_left(times, time)
    if index == 0 or index == len(times):
        return None
    first = rows[index - 1]
    second = rows[index]
    gap = second[0] - first[0]
    if gap > POSE_GAP_LIMIT:
        return None
    blend = (time - first[0]) / gap
    xyz = [(1 - blend) * a + blend * b for a, b in zip(first[1][:3], second[1][:3])]
    return xyz + slerp(first[1][3:], second[1][3:], blend)


def pair(frames, depth, poses):
    depth_times = [time for time, _ in depth]
    pose_times = [time for time, _ in poses]
    paired = []
    for rgb_time, rgb_path in frames:
        depth_time, depth_path = nearest(depth, depth_times, rgb_time)
        if abs(rgb_time - depth_time) > RGB_DEPTH_LIMIT:
            continue
        pose = pose_at(poses, pose_times, depth_time)
        if pose is None or (paired and depth_time <= paired[-1][0]):
            continue
        paired.append((depth_time, rgb_path, depth_path, pose, abs(rgb_time - depth_time)))
    return paired


def sample_frames(candidates, count):
    if len(candidates) < count:
        raise ValueError("Too few synchronized frames")
    start, end = candidates[0][0], candidates[-1][0]
    times = [entry[0] for entry in candidates]
    result = []
    for i in range(count):
        sample = nearest(candidates, times, start + i * (end - start) / (count - 1))
        if result and sample[0] <= result[-1][0]:
            continue
        result.append(sample)
    return result


def pack(archive, output, count):
    names = {"rgb.txt", "depth.txt", "groundtruth.txt"}
    tables = read_members(archive, names)
    rgb = records(tables["rgb.txt"], lambda row: row[0])
    depth = records(tables["depth.txt"], lambda row: row[0])
    poses = records(tables["groundtruth.txt"], lambda row: [float(value) for value in row])
    samples = sample_frames(pair(rgb, depth, poses), count)
    media = read_members(archive, {path for frame in samples for path in frame[1:3]})
    t0 = samples[0][0]
    scale_x = WIDTH / 640
    scale_y = HEIGHT / 480
    fx, fy, cx, cy = INTRINSICS
    header = {
        "title": "Freiburg desk",
        "width": WIDTH,
        "height": HEIGHT,
        "intrinsics": {
            "fx": fx * scale_x,
            "fy": fy * scale_y,
            "cx": (cx + .5) * scale_x - .5,
            "cy": (cy + .5) * scale_y - .5,
        },
        "depthScale": .0002,
        "frames": [{"time": round(time - t0, 6), "pose": pose} for time, _, _, pose, _ in samples],
    }
    metadata = json.dumps(header, ensure_ascii=True, separators=(",", ":")).encode("utf-8")
    metadata += b" " * (len(metadata) % 2)
    with output.open("wb") as file, gzip.GzipFile(filename="", fileobj=file, mode="wb", mtime=0) as stream:
        stream.write(b"RDS1" + struct.pack("<I", len(metadata)) + metadata)
        for _, rgb_path, depth_path, _, _ in samples:
            with Image.open(io.BytesIO(media[depth_path])) as depth_image:
                depth_image = depth_image.resize((WIDTH, HEIGHT), Image.Resampling.NEAREST)
                stream.write(struct.pack(f"<{WIDTH * HEIGHT}H", *depth_image.getdata()))
            with Image.open(io.BytesIO(media[rgb_path])) as color_image:
                color_image = color_image.convert("RGB").resize((WIDTH, HEIGHT), Image.Resampling.LANCZOS)
                stream.write(color_image.tobytes())
    print(f"{len(samples)} frames · {samples[-1][0]-t0:.3f} s · "
          f"max RGB/depth skew {max(frame[4] for frame in samples)*1e3:.1f} ms · {output.stat().st_size:,} bytes")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--frames", type=int, default=72, choices=range(2, 151), metavar="[2–150]")
    args = parser.parse_args()
    pack(args.archive, args.output, args.frames)
