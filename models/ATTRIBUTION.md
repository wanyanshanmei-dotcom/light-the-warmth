# Foreground detection assets

The local foreground detector uses U²-Netp and the WASM-only ONNX Runtime Web build. These assets load from this site when foreground analysis starts. Photograph data is processed on the device.

- **U²-Netp.** Xuebin Qin, Zichen Zhang, Chenyang Huang, Masood Dehghan, Osmar R. Zaiane and Martin Jagersand, *U²-Net: Going Deeper with Nested U-Structure for Salient Object Detection*, Pattern Recognition 106 (2020), 107404. [Original implementation, weights and license](https://github.com/xuebinqin/U-2-Net). The included ONNX export is the [rembg release asset](https://github.com/danielgatis/rembg/releases/download/v0.0.0/u2netp.onnx), verified against the checksum in [rembg's model loader](https://github.com/danielgatis/rembg/blob/main/rembg/sessions/u2netp.py). The upstream Apache 2.0 license is included as `U2Net-LICENSE.txt`.
- **ONNX Runtime Web 1.22.0.** Copyright Microsoft Corporation. [Pinned npm distribution](https://www.npmjs.com/package/onnxruntime-web/v/1.22.0). The original project's MIT license and third-party notices are included from the [matching official runtime release](https://pypi.org/project/onnxruntime/1.22.0/).
