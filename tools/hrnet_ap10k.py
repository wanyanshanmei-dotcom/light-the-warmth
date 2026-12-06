"""Local reproducer for the MMPose HRNet-W32 AP-10K checkpoint.

Architecture and parameter names follow the OpenMMLab MMPose implementation.
See models/MMPose-LICENSE.txt and models/ATTRIBUTION.md.
"""
import torch
import torch.nn.functional as F
from torch import nn


def conv(inp, out, kernel=3, stride=1, padding=1):
    return nn.Conv2d(inp, out, kernel, stride, padding, bias=False)


class Basic(nn.Module):
    def __init__(self, width):
        super().__init__()
        self.conv1 = conv(width, width)
        self.bn1 = nn.BatchNorm2d(width)
        self.conv2 = conv(width, width)
        self.bn2 = nn.BatchNorm2d(width)

    def forward(self, x):
        out = F.relu(self.bn1(self.conv1(x)))
        out = self.bn2(self.conv2(out))
        return F.relu(out + x)


class Bottleneck(nn.Module):
    def __init__(self, inp):
        super().__init__()
        self.conv1 = conv(inp, 64, 1, padding=0)
        self.bn1 = nn.BatchNorm2d(64)
        self.conv2 = conv(64, 64)
        self.bn2 = nn.BatchNorm2d(64)
        self.conv3 = conv(64, 256, 1, padding=0)
        self.bn3 = nn.BatchNorm2d(256)
        self.downsample = nn.Sequential(conv(inp, 256, 1, padding=0), nn.BatchNorm2d(256)) if inp != 256 else None

    def forward(self, x):
        out = F.relu(self.bn1(self.conv1(x)))
        out = F.relu(self.bn2(self.conv2(out)))
        out = self.bn3(self.conv3(out))
        return F.relu(out + (x if self.downsample is None else self.downsample(x)))


class StageModule(nn.Module):
    def __init__(self, widths, out_count):
        super().__init__()
        self.branches = nn.ModuleList(nn.Sequential(*(Basic(width) for _ in range(4))) for width in widths)
        self.fuse_layers = nn.ModuleList()
        for i in range(out_count):
            layer = nn.ModuleList()
            for j in range(len(widths)):
                if j > i:
                    part = nn.Sequential(conv(widths[j], widths[i], 1, padding=0), nn.BatchNorm2d(widths[i]), nn.Upsample(scale_factor=2 ** (j-i), mode="nearest"))
                elif j < i:
                    path = []
                    for k in range(i - j):
                        last = k == i-j-1
                        out = widths[i] if last else widths[j]
                        operations = [conv(widths[j], out, stride=2), nn.BatchNorm2d(out)]
                        if not last:
                            operations.append(nn.ReLU())
                        path.append(nn.Sequential(*operations))
                    part = nn.Sequential(*path)
                else:
                    part = None
                layer.append(part)
            self.fuse_layers.append(layer)

    def forward(self, values):
        values = [branch(value) for branch, value in zip(self.branches, values)]
        return [F.relu(sum(value if layer is None else layer(value) for layer, value in zip(fusers, values))) for fusers in self.fuse_layers]


def transition(before, after):
    parts = nn.ModuleList()
    for i, output in enumerate(after):
        if i < len(before):
            parts.append(None if before[i] == output else nn.Sequential(conv(before[i], output), nn.BatchNorm2d(output), nn.ReLU()))
        else:
            path = []
            for j in range(i + 1 - len(before)):
                width = output if j == i - len(before) else before[-1]
                path.append(nn.Sequential(conv(before[-1], width, stride=2), nn.BatchNorm2d(width), nn.ReLU()))
            parts.append(nn.Sequential(*path))
    return parts


class HRNet(nn.Module):
    def __init__(self, all_scales=False):
        super().__init__()
        self.all_scales = all_scales
        self.conv1 = conv(3, 64, stride=2)
        self.bn1 = nn.BatchNorm2d(64)
        self.conv2 = conv(64, 64, stride=2)
        self.bn2 = nn.BatchNorm2d(64)
        self.layer1 = nn.Sequential(Bottleneck(64), Bottleneck(256), Bottleneck(256), Bottleneck(256))
        widths = [32, 64, 128, 256]
        for i, modules in enumerate((1, 4, 3), start=2):
            before = [256] if i == 2 else widths[:i-1]
            after = widths[:i]
            setattr(self, f"transition{i-1}", transition(before, after))
            setattr(self, f"stage{i}", nn.Sequential(*(StageModule(after, 1 if i == 4 and k == modules-1 and not all_scales else i) for k in range(modules))))

    def forward(self, x):
        x = F.relu(self.bn1(self.conv1(x)))
        x = F.relu(self.bn2(self.conv2(x)))
        values = [self.layer1(x)]
        for i in range(2, 5):
            parts = getattr(self, f"transition{i-1}")
            values = [values[j] if layer is None else layer(values[j] if j < len(values) else values[-1]) for j, layer in enumerate(parts)]
            values = getattr(self, f"stage{i}")(values)
        return values if self.all_scales else values[0]


class AP10K(nn.Module):
    def __init__(self):
        super().__init__()
        self.backbone = HRNet()
        self.keypoint_head = nn.Module()
        self.keypoint_head.final_layer = nn.Conv2d(32, 17, 1)

    def forward(self, x):
        return self.keypoint_head.final_layer(self.backbone(x))
