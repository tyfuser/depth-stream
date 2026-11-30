<h1><img src="public/logo.svg" width="40" height="40" alt=""> &nbsp;Depth Stream</h1>

Replay a recorded RGB-D scan, build its 3D point cloud frame by frame, and move a section plane through the result. The bundled Freiburg desk capture contains **72 registered frames over 19.82 seconds**.

[**Open the live viewer**](https://tyfuser.github.io/depth-stream/) · [Data and calibration](DATA.md) · [Run locally](#run-locally)

<a href="https://tyfuser.github.io/depth-stream/">
  <picture>
    <source media="(max-width: 600px) and (prefers-reduced-motion: reduce)" srcset="docs/section-still-mobile.webp">
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/section-still.webp">
    <source media="(max-width: 600px)" srcset="docs/section-demo-mobile.webp">
    <img src="docs/section-demo.webp" alt="The live Freiburg desk cloud in color, followed by a section plane moving through it at the unchanged capture time of 15.35 seconds.">
  </picture>
</a>

*Browser recording at 15.35 s. Moving the plane changes the highlighted 16 cm band while the sensor frame and capture time stay fixed.*

## Read the capture

- **Replay capture** starts at the first recorded frame. Pause, resume, or seek to a frame. The sensor image, point count and 3D result follow the committed frame.
- **Section** shows the selected band in rust and retains the rest of the scan for context. Drag the grip, use the range control, or focus the grip and press the arrow keys. The offset is measured from the first camera along the reference vertical.
- **RGB / Depth** switches the recorded sensor view at the same timestamp. Missing depth remains visible as black gaps. Orbit the 3D view to see which surfaces were recorded.
- **Export PLY** saves the current fused cloud in metres with vertex colors. **Open capture** accepts a local [RDS1 packet](DATA.md#packet-format). Input files stay in the browser.

## The same sensor frame in color and depth

![Registered RGB and depth from Freiburg desk frame 56 at 15.35 seconds, with missing depth on parts of the monitors and room background.](docs/registered-frame.webp)

*Frame 56 of 72 · 15.35 s.* The registered depth image determines where each color sample lands in 3D. Gaps in measured depth explain missing surfaces in the reconstruction.

## How it works

1. The bundled frames use synchronized Kinect RGB and depth from the TUM Freiburg1/desk benchmark. Translation is interpolated linearly and camera orientation is interpolated along the shortest quaternion arc.
2. A worker back-projects pixels with valid depth and transforms them with the supplied poses into the first camera’s coordinate system. The 28 mm default voxel grid averages the position and RGB of repeated observations.
3. The viewport draws voxel centroids. Sectioning changes their display, and the PLY export retains the full fused frame. The solver caps the result at 180,000 occupied voxels and reports when it cannot add more.

At the default resolution, the bundled capture grows from **3,363 points at frame 1** to **82,474 at frame 72**. This is an accumulated point cloud using recorded poses. Its gaps, overlapping surfaces and sensor noise remain visible. [Back-projection and export](src/geometry.js) · [Fusion](src/fusion.js) · [Verification](test/reconstruction.test.js)

## Run locally

Use Node.js 22.12 or later. The interactive 3D viewport uses WebGL 2. Sensor replay and PLY export also work without WebGL 2.

```sh
git clone https://github.com/tyfuser/depth-stream.git
cd depth-stream
npm ci
npm run dev
```

```sh
npm test
npm run build
npx playwright install chromium
npm run test:browser
```

The static build is in `dist/`. [Report an issue](https://github.com/tyfuser/depth-stream/issues/new) with your browser, capture and frame number.

## Data credit

The sample and recorded figures use **Freiburg1/desk** from Jürgen Sturm, Nikolas Engelhard, Felix Endres, Wolfram Burgard and Daniel Cremers, *A Benchmark for the Evaluation of RGB-D SLAM Systems*, IROS 2012. The redistributed data is [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The published packet is a resampled and downscaled subset with interpolated poses. [TUM benchmark](https://cvg.cit.tum.de/data/datasets/rgbd-dataset) · [File conventions](https://cvg.cit.tum.de/data/datasets/rgbd-dataset/file_formats) · [Rebuild the sample](DATA.md)
