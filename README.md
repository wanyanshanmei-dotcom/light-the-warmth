# The Warmth We Keep

An interactive dot portrait and memory studio by Shanmei Wanyan. Choose a photograph to see the original, its dot portrait, and its memories together. Photographs and memories stay in the browser. The studio can download a collection backup or import a previous backup. Each new memory lights the next dot from left to right, with dots at exactly the same horizontal coordinate ordered from top to bottom. The portrait sits between narrow paper margins. A newly lit dot sparkles briefly, including at the edge of the portrait. Selecting a lit dot reveals its memory card with a soft glow.

[Artist’s example](https://wanyanshanmei-dotcom.github.io/light-the-warmth/#example) · [Try it for yourself](https://wanyanshanmei-dotcom.github.io/light-the-warmth/studio.html)

## The artist’s example

I made this portrait of my family dog with the same browser studio you can use for your own photos. This page loads the saved dot layout so you can start lighting it right away. Your own photos stay on your device.

The saved layout has 7,850 visible dots and starts with 2,355 lights. The studio followed the same four weighted Voronoi passes used for visitor photographs. d3-delaunay supplies the nearest-dot queries and the Python sampler runs through Pyodide.

## How a photograph becomes a dot portrait

1. YOLOX Nano finds people and animals in the photograph. PPHumanSeg builds the mask for human-only portraits. U²-Netp handles pets, mixed scenes, and photos with an unfamiliar subject.
2. YuNet finds a face crop, then MediaPipe Face Landmarker locates the iris centers. For a single mammal without a person in the image, RTMPose-m AP-10K locates animal eyes. If RTMPose returns no usable eye, the studio turns the photo 180 degrees and confirms a pair of eyes across two crop sizes using the same model. The same model can also compare a tighter upright crop against its horizontal mirror. For a plausible second eye in deep shadow, a brighter inference copy can confirm the landmark. A local eyelid check drops pairs with clear closed-eye evidence. Eye detection runs automatically when you choose a photograph. **Focus on the subject** controls whether the portrait applies the foreground mask. With subject focus enabled, the studio checks the outline on the full photograph and adjusts any analysis crop to keep the detected subject. It places the resulting dots at their original scale and position on the page. The journal preserves the original photograph, the layout, and memory locations through reprocessing and backup restores. When a single pet’s initial mask covers too little of its detected box and leaves a clear gap on one side, the studio can use MobileSAM to recover more of the silhouette. The browser downloads pinned model files on demand and processes the photograph on the device.
3. The Python sampler gives the subject more dots and adds smaller dots around accepted eye locations. It uses four rounds of weighted Voronoi refinement. Pyodide runs the sampler in the browser. Saved memories keep their original locations when a portrait is reprocessed.

MediaPipe's eye corners and lid landmarks guide two short curves for small or narrow human eyes. Where the photo has enough contrast inside the eyelids, the sampler uses the local light and dark levels to preserve details such as the iris and lighter gaps. The adjustments to density, tone and dot size taper with distance from the lids in the same image-wide field. The sampler uses its existing point budget and four Voronoi passes. [Feature-guided Image Stippling](https://doi.org/10.1111/j.1467-8659.2008.01259.x) · [Interpolation of Point Distributions for Digital Stippling](https://arxiv.org/abs/2307.00938)

[Foreground model and runtime credits](models/ATTRIBUTION.md) · [VoroPlex attribution for an earlier exhibit study](assets/VoroPlex-LICENSE.txt)

## Local preview

Run `python3 preview.py`, then open [the studio](http://127.0.0.1:4173/studio.html). The public site is served from the root of `main` by GitHub Pages. The optional HRNet checkpoint is loaded only on the loopback preview, after the RTMPose retry returns no usable eye. It lives at `review/models/hrnet-w32-ap10k-local.onnx`. See the [model credits](models/ATTRIBUTION.md) for its origin and current redistribution status.

### Optional HRNet-W32 fallback for local review

RTMPose-m runs in the public studio. The loopback preview can also consult HRNet-W32 when the RTMPose retry returns no accepted eye. Install the optional checkpoint locally because its public redistribution terms remain unverified.

From the checkout root, use Python 3.13. The following package versions reproduced the audit file on macOS.

```sh
warmth_setup="$(mktemp -d)"
python3.13 -m venv "$warmth_setup/venv"
warmth_python="$warmth_setup/venv/bin/python"
"$warmth_python" -m pip install numpy==2.5.5 onnx==1.22.0 torch==2.15.0
curl -fL 'https://download.openmmlab.com/mmpose/animal/hrnet/hrnet_w32_ap10k_256x256-18aac840_20211029.pth' -o "$warmth_setup/hrnet.pth"
"$warmth_python" tools/build_hrnet.py "$warmth_setup/hrnet.pth"
"$warmth_python" preview.py
```

Open [the local studio](http://127.0.0.1:4173/studio.html). The converter checks the official checkpoint's SHA-256 before loading its weights. It writes `review/models/hrnet-w32-ap10k-local.onnx` with the left eye, right eye and nose heatmaps and per-output-channel INT8 weight storage. Audit SHA-256: `2ed40e459683a74ee1bc2df51e25cc5778c5080756ba0302ade18c9d8084ae3b`. Keep the downloaded and generated weights out of commits and published site bundles. [MMPose model index](https://github.com/open-mmlab/mmpose/blob/main/configs/animal_2d_keypoint/topdown_heatmap/ap10k/hrnet_ap10k.yml)
