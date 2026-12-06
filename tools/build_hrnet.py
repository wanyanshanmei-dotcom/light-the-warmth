"""Convert the verified MMPose HRNet-W32 AP-10K checkpoint for local review."""
import argparse
import hashlib
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
import onnx
import torch
from onnx import TensorProto, helper, numpy_helper

from hrnet_ap10k import AP10K


CHECKPOINT_SHA256 = "18aac840eee49f190e1443d93c6c23784920d2fd90813a42d35c918ec23a36e9"
OUTPUT = Path(__file__).resolve().parents[1] / "review" / "models" / "hrnet-w32-ap10k-local.onnx"


def sha256(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def export_eyes(checkpoint, output):
    torch.set_num_threads(4)
    state = torch.load(checkpoint, map_location="cpu", weights_only=True)
    model = AP10K().eval()
    model.load_state_dict(state["state_dict"], strict=True)

    # Retain the left eye, right eye and nose heatmaps from the AP-10K head.
    original_head = model.keypoint_head.final_layer
    eye_head = torch.nn.Conv2d(32, 3, 1)
    with torch.no_grad():
        eye_head.weight.copy_(original_head.weight[:3])
        eye_head.bias.copy_(original_head.bias[:3])
    model.keypoint_head.final_layer = eye_head.eval()
    torch.onnx.export(
        model, (torch.zeros((1, 3, 256, 256)),), str(output),
        input_names=["input"], output_names=["heatmaps"], opset_version=13,
        dynamo=False,
    )


def pack_convolutions(model):
    """Store the weights as per-output-channel INT8 with graph dequantization."""
    weights = {node.input[1] for node in model.graph.node if node.op_type == "Conv"}
    initializers = []
    dequantizers = []
    for tensor in model.graph.initializer:
        if tensor.name not in weights or tensor.data_type != TensorProto.FLOAT:
            initializers.append(tensor)
            continue
        values = numpy_helper.to_array(tensor)
        if values.size <= 128 or values.ndim != 4:
            initializers.append(tensor)
            continue

        peak = np.max(np.abs(values), axis=(1, 2, 3))
        scale = np.maximum(peak / 127, np.finfo("float32").tiny).astype("float32")
        packed = np.clip(np.rint(values / scale[:, None, None, None]), -127, 127).astype("int8")
        packed_name = tensor.name + "__q8"
        scale_name = tensor.name + "__scale"
        initializers.extend((
            numpy_helper.from_array(packed, packed_name),
            numpy_helper.from_array(scale, scale_name),
        ))
        dequantizers.append(
            helper.make_node("DequantizeLinear", [packed_name, scale_name], [tensor.name], axis=0)
        )

    nodes = list(model.graph.node)
    model.graph.ClearField("initializer")
    model.graph.ClearField("node")
    model.graph.initializer.extend(initializers)
    model.graph.node.extend(dequantizers + nodes)
    model.metadata_props.add(key="weights", value="OpenMMLab MMPose HRNet-w32 AP-10K, epoch 210")
    model.metadata_props.add(
        key="web_adaptation",
        value="Keep eye/eye/nose heatmaps; per-output-channel int8 weight storage with floating-point convolution",
    )
    return len(dequantizers)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("checkpoint", type=Path)
    args = parser.parse_args()
    if sha256(args.checkpoint) != CHECKPOINT_SHA256:
        raise SystemExit(f"Unexpected SHA-256 for {args.checkpoint}. Use the verified OpenMMLab download.")

    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=OUTPUT.parent) as staging:
        float_path = Path(staging) / "hrnet-float.onnx"
        export_eyes(args.checkpoint, float_path)
        model = onnx.load(float_path)
        count = pack_convolutions(model)
        onnx.checker.check_model(model)
        quantized_path = Path(staging) / OUTPUT.name
        onnx.save(model, quantized_path)
        quantized_path.replace(OUTPUT)

    print(f"{OUTPUT.name}: {count} packed kernels, SHA-256 {sha256(OUTPUT)}")


if __name__ == "__main__":
    main()
