# Capture data

The built-in packet contains 72 RGB-D frames from **Freiburg1/desk**. It keeps the valid synchronized window from depth timestamp 1305031453.374112 to 1305031473.190828. The recorded interval is 19.816716 seconds. The maximum RGB–depth pairing difference among the exported frames is 17.6 ms.

The source is J. Sturm, N. Engelhard, F. Endres, W. Burgard and D. Cremers, *A Benchmark for the Evaluation of RGB-D SLAM Systems*, IROS 2012. [TUM benchmark and license](https://cvg.cit.tum.de/data/datasets/rgbd-dataset#license) · [Sequence downloads](https://cvg.cit.tum.de/data/datasets/rgbd-dataset/download) · [Sensor and pose conventions](https://cvg.cit.tum.de/data/datasets/rgbd-dataset/file_formats) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)

## Sample conversion

The converter visits source colors in time order, pairs each with the nearest depth frame within 32 ms, and keeps increasing, unique depth timestamps. It requires pose samples on both sides of the selected depth timestamp, with a gap no greater than 50 ms. Camera translation is linearly interpolated and the quaternion is interpolated on the shortest arc. It chooses 72 unique pairs approximately evenly over the valid interval.

Both registered images are resized to 192 × 144. RGB uses Lanczos resizing and the depth array uses nearest-neighbor sampling to preserve measurements and missing-value sentinels. The TUM-recommended ROS default intrinsics become `fx=157.5, fy=157.5, cx=95.5, cy=71.5` after pixel-center scaling. Each depth count is 0.0002 m. TUM already corrects scale in the distributed PNGs.

With Python and Pillow available, download the Freiburg1/desk TGZ from TUM and run:

```sh
python3 scripts/prepare-tum.py rgbd_dataset_freiburg1_desk.tgz public/freiburg-desk.rgbd.gz
shasum -a 256 public/freiburg-desk.rgbd.gz
```

The committed packet SHA-256 is `dda50f1f470f786a8f28e0fb46ab31508a71a24c71f1cf2a6a94e545bf2f74ab`. The gzip timestamp is fixed to zero.

## Packet format

An imported file contains uncompressed little-endian RDS1 data. The built-in example wraps the same bytes in gzip for transfer.

| Part | Encoding |
| --- | --- |
| Magic | Four ASCII bytes `RDS1` |
| Header length | Unsigned little-endian 32-bit integer |
| Header | UTF-8 JSON padded with spaces to an even byte length |
| Frames | For each frame, one row-major `uint16` depth array followed by row-major interleaved `uint8` RGB data |

The header contains `title`, `width`, `height`, `intrinsics` with `fx`, `fy`, `cx` and `cy`, `depthScale` in metres per depth count, and `frames`. A frame contains elapsed seconds as `time` and `pose: [tx, ty, tz, qx, qy, qz, qw]`. Translation is in metres. Each pose transforms the optical camera to the shared world frame. Depth is registered to the color image. Zero is reserved for missing samples. The format accepts up to 150 frames, 640 × 480 pixels, an even pixel count and 55 MiB of data.

Depth Stream accepts depth from 0.25 to 5.5 m and bounds point locations at ±25 m in the first-camera basis. The exported PLY basis is `+X` right, `+Y` up and `−Z` forward. Section offset is relative to the first camera. The bundled example uses the motion-capture vertical, while imported files use the first camera’s up axis.
