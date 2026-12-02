# The Warmth We Keep

An interactive dot portrait and memory studio by Shanmei Wanyan. Choose a photograph to see the original, portrait, and memories together. New memories automatically light dots from left to right, with top-to-bottom order when the horizontal coordinates are equal. Photographs and memories stay in the browser. The studio can download a collection backup or import a previous backup.

[Artist’s example](https://wanyanshanmei-dotcom.github.io/light-the-warmth/#example) · [Try it for yourself](https://wanyanshanmei-dotcom.github.io/light-the-warmth/studio.html)

The browser studio uses Python to generate new dot portraits. [Pyodide](https://pyodide.org/) runs the [sampler](stipple_core.py) on the device.

GitHub Pages publishes the root of the main branch. Serve this repository with `python3 -m http.server 4173` for local development. See [foreground model and runtime credits](models/ATTRIBUTION.md) and [VoroPlex attribution](assets/VoroPlex-LICENSE.txt).
