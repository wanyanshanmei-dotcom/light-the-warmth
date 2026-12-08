"""Deterministic weighted Voronoi stippling for the photo studio."""

from array import array
from math import ceil, exp, floor, log1p, sqrt
from operator import itemgetter


POINT_COUNT = 8500
CANDIDATE_COUNT = 52000


def _clamp(value):
    if value <= 0:
        return 0
    if value >= 1:
        return 1
    return value


def _round_positive(value):
    # Match the original browser's rounding, including ties at half a pixel.
    whole = floor(value)
    return whole + (value - whole >= 0.5)


def _random_values():
    state = 0x7F4A7C15
    while True:
        state ^= (state << 13) & 0xFFFFFFFF
        state ^= state >> 17
        state ^= (state << 5) & 0xFFFFFFFF
        yield state / 4294967296


def _pixel_tones(width, height, rgba):
    tones = array("f", [0]) * (width * height)
    for index in range(len(tones)):
        offset = index * 4
        alpha = rgba[offset + 3] / 255
        luminance = (
            0.2126 * rgba[offset] + 0.7152 * rgba[offset + 1] + 0.0722 * rgba[offset + 2]
        ) / 255
        tones[index] = 1 - alpha * (1 - luminance)
    return tones


def _neighborhood_means(width, height, tones):
    stride = width + 1
    sums = array("d", [0]) * (stride * (height + 1))
    for y in range(height):
        row = 0
        for x in range(width):
            row += tones[y * width + x]
            sums[(y + 1) * stride + x + 1] = row + sums[y * stride + x + 1]

    def with_radius(radius):
        columns = [
            (max(0, x - radius), min(width, x + radius + 1))
            for x in range(width)
        ]

        def row_means(y):
            top = max(0, y - radius)
            bottom = min(height, y + radius + 1)
            upper = top * stride
            lower = bottom * stride
            return [
                (sums[lower + right] - sums[lower + left] - sums[upper + right] + sums[upper + left])
                / ((right - left) * (bottom - top))
                for left, right in columns
            ]

        return row_means

    return with_radius


def _smoothstep(value):
    t = _clamp(value)
    return t * t * (3 - 2 * t)


def _focus_weight(confidence):
    return _smoothstep((confidence - 0.20) / 0.55)


def _tone_bounds(tones, foreground):
    histogram = [0] * 256
    count = 0
    for index, tone in enumerate(tones):
        if foreground is not None and foreground[index] < 0.5:
            continue
        histogram[_round_positive(tone * 255)] += 1
        count += 1

    def percentile(fraction):
        total = 0
        threshold = max(1, count * fraction)
        for index, frequency in enumerate(histogram):
            total += frequency
            if total >= threshold:
                return index / 255
        return 1

    return min(0.20, percentile(0.03)), max(0.64, percentile(0.97))


def _feature_influence(width, height, faces):
    if not faces:
        return None
    influence = array("f", [0]) * (width * height)
    for face in faces:
        strength = min(1, 0.18 / max(0.04, face["width"]))
        face_width, face_height = face["width"] * width, face["height"] * height
        marks = [
            *((point, 0.14, 0.105, 1) for point in face["eyes"]),
            (face["nose"], 0.12, 0.14, 0.72),
            *((point, 0.18, 0.09, 0.82) for point in face["mouth"]),
        ]
        for point, spread_x, spread_y, mark_strength in marks:
            center_x = point["x"] * width
            center_y = point["y"] * height
            scale_x = max(1.5, face_width * spread_x)
            scale_y = max(1.5, face_height * spread_y)
            for y in range(max(0, floor(center_y - scale_y * 2)), min(height, ceil(center_y + scale_y * 2))):
                dy = (y - center_y) / scale_y
                for x in range(max(0, floor(center_x - scale_x * 2)), min(width, ceil(center_x + scale_x * 2))):
                    dx = (x - center_x) / scale_x
                    distance = dx * dx + dy * dy
                    index = y * width + x
                    influence[index] = max(influence[index], exp(-distance / 2) * mark_strength * strength)
    return influence


def _eyelid_fields(width, height, faces, tones):
    """Use the projected eyelids where a round eye weight would obscure detail."""
    area = rim = opening_weight = detail = None
    for face in faces:
        for contour in face.get("eyeContours", ()):
            outer, inner = contour["outer"], contour["inner"]
            ox, oy = outer["x"] * width, outer["y"] * height
            dx = inner["x"] * width - ox
            dy = inner["y"] * height - oy
            span = sqrt(dx * dx + dy * dy)
            if span < 6:
                continue
            ux, uy = dx / span, dy / span

            def project(point):
                px = point["x"] * width - ox
                py = point["y"] * height - oy
                return (px * ux + py * uy) / span, py * ux - px * uy

            upper_t, upper_y = project(contour["upper"])
            lower_t, lower_y = project(contour["lower"])
            if not (0.20 <= upper_t <= 0.80 and 0.20 <= lower_t <= 0.80):
                continue
            opening = abs(upper_y - lower_y) / span
            narrow = _smoothstep((0.23 - opening) / 0.16)
            small = 0.78 * _smoothstep((38 - span) / 24)
            tightness = max(narrow, small) * _smoothstep((span - 6) / 9)
            if tightness == 0:
                continue
            upper_curve = upper_y / (upper_t * (1 - upper_t))
            lower_curve = lower_y / (lower_t * (1 - lower_t))
            low_curve, high_curve = min(upper_curve, lower_curve), max(upper_curve, lower_curve)
            if area is None:
                area, rim, opening_weight, detail = (
                    array("f", [0]) * (width * height) for _ in range(4)
                )
            support = max(2.5, 0.26 * span)
            line_width = max(0.8, min(2.1, 0.045 * span))
            pad = support + max(abs(upper_curve), abs(lower_curve)) / 4
            eye_samples = []
            for y in range(max(0, floor(min(oy, oy + dy) - pad)), min(height, ceil(max(oy, oy + dy) + pad))):
                py = y + 0.5 - oy
                for x in range(max(0, floor(min(ox, ox + dx) - pad)), min(width, ceil(max(ox, ox + dx) + pad))):
                    px = x + 0.5 - ox
                    t = (px * ux + py * uy) / span
                    along = _clamp(t)
                    taper = _smoothstep(1 - 6 * abs(t - along))
                    if taper == 0:
                        continue
                    curve = along * (1 - along)
                    normal = py * ux - px * uy
                    low, high = low_curve * curve, high_curve * curve
                    distance = min(abs(normal - low), abs(normal - high))
                    index = y * width + x
                    area[index] = max(area[index], tightness * taper * _smoothstep(1 - distance / support))
                    rim[index] = max(rim[index], tightness * taper * _smoothstep(1 - distance / line_width))
                    interior = min(normal - low, high - normal)
                    if interior > 0:
                        blend = tightness * _smoothstep(interior / 1.6)
                        eye_samples.append((tones[index], index, blend))
            if len(eye_samples) >= 8:
                eye_samples.sort()
                black = eye_samples[floor(0.12 * (len(eye_samples) - 1))][0]
                white = eye_samples[ceil(0.83 * (len(eye_samples) - 1))][0]
                if white - black >= 0.075:
                    for tone, index, blend in eye_samples:
                        opening_weight[index] = max(opening_weight[index], blend)
                        detail[index] = max(detail[index], blend * _smoothstep((white - tone) / (white - black)))
    return area, rim, opening_weight, detail


def _attention_fields(width, height, faces, eye_guides):
    eyes = array("f", [0]) * (width * height) if eye_guides or any(face["eyes"] for face in faces) else None
    hair = array("f", [0]) * (width * height) if faces else None

    def add_eye(eye, spread_x, spread_y):
        cx, cy = eye["x"] * width, eye["y"] * height
        for y in range(max(0, floor(cy - 2 * spread_y)), min(height, ceil(cy + 2 * spread_y))):
            dy = ((y + 0.5 - cy) / spread_y) ** 2
            for x in range(max(0, floor(cx - 2 * spread_x)), min(width, ceil(cx + 2 * spread_x))):
                distance = ((x + 0.5 - cx) / spread_x) ** 2 + dy
                weight = _clamp((exp(-distance / 2) - 0.135) / 0.865)
                index = y * width + x
                eyes[index] = max(eyes[index], weight)

    for face in faces:
        face_width, face_height = face["width"] * width, face["height"] * height
        left = face["x"] * width
        top = face["y"] * height
        landmarks = face["eyes"]
        cx = left + face_width / 2
        cy = top + 0.38 * face_height
        if landmarks:
            cy = sum(eye["y"] for eye in landmarks) * height / len(landmarks)
        if len(landmarks) == 2:
            cx = sum(eye["x"] for eye in landmarks) * width / 2
        # Keep the cheeks and facial features. The upper and outer head region
        # supplies a soft hair prior which the local tone refines below.
        for y in range(max(0, floor(top - 0.62 * face_height)), min(height, ceil(top + 1.16 * face_height))):
            above_eyes = _clamp((cy - y - 0.13 * face_height) / (0.28 * face_height))
            taper = _clamp((top + 1.18 * face_height - y) / (0.33 * face_height))
            for x in range(max(0, floor(left - 0.46 * face_width)), min(width, ceil(left + 1.46 * face_width))):
                sideways = abs(x - cx) / face_width
                side = _clamp((sideways - 0.42) / 0.30)
                outer = _clamp((1.10 - sideways) / 0.26)
                index = y * width + x
                hair[index] = max(hair[index], max(above_eyes, side) * taper * outer)
        if not eye_guides:
            spread_x = max(3, 0.124 * face_width)
            spread_y = max(2, 0.071 * face_height)
            for eye in face["eyes"]:
                add_eye(eye, spread_x, spread_y)

    # A corrected set of eye centers takes precedence, including on animal photos.
    short_side = min(width, height)
    spread_x, spread_y = max(3, 0.039 * short_side), max(2, 0.027 * short_side)
    for eye in eye_guides:
        add_eye(eye, spread_x, spread_y)
    return eyes, hair


def _build_density(width, height, tones, foreground, faces, eye_guides=()):
    black, white = _tone_bounds(tones, foreground)
    features = _feature_influence(width, height, faces)
    eyes, hair = _attention_fields(width, height, faces, eye_guides)
    narrow_eyes, eyelids, opening, eye_tone = (
        _eyelid_fields(width, height, faces, tones) if not eye_guides else (None, None, None, None)
    )
    density = array("f", [0]) * len(tones)
    ink = array("f", [0]) * len(tones)
    short_side = min(width, height)
    fine_radius = max(1, _round_positive(short_side * 0.004))
    broad_radius = max(fine_radius + 2, _round_positive(short_side * 0.022))
    means = _neighborhood_means(width, height, tones)
    fine_means = means(fine_radius)
    broad_means = means(broad_radius)
    focus_total = 0
    for y in range(height):
        row = y * width
        north = max(0, y - 2) * width
        south = min(height - 1, y + 2) * width
        fine_row = fine_means(y)
        broad_row = broad_means(y)
        for x in range(width):
            index = row + x
            tone = tones[index]
            fine = fine_row[x]
            broad = broad_row[x]
            difference = broad - fine
            small = 0.58 * fine + 0.42 * tone
            feature = features[index] if features is not None else 0
            eye = eyes[index] if eyes is not None else 0
            narrow = narrow_eyes[index] if narrow_eyes is not None else 0
            inside = opening[index] if opening is not None else 0
            hair_weight = hair[index] if hair is not None else 0
            shade = _clamp((white - small) / (white - black))
            dark_detail = _clamp(4.3 * difference + 1.2 * max(0, fine - tone))
            light_detail = _clamp(-3.8 * difference + 3.3 * max(0, tone - fine))
            # Preserve compact bright reflections in dark material such as a dog's eye.
            highlight = max(
                tone, tones[row + max(0, x - 2)], tones[row + min(width - 1, x + 2)],
                tones[north + x], tones[south + x],
            )
            reflection = _clamp((0.38 - broad) / 0.25) * _clamp(
                (0.65 * highlight + 0.35 * fine - broad - 0.055) / 0.19
            )
            contrast = _clamp(3.2 * abs(difference) + 0.9 * abs(fine - tone))
            visible_dark = 0
            if narrow > 0:
                # Preserve differences between dark iris and actual lighter pixels.
                visible_dark = eye_tone[index]
                lid = eyelids[index] * _clamp((broad - tone + 0.02) / 0.22)
                reflection = max(reflection, 0.88 * (inside - visible_dark))
                eye = max(eye * (1 - 0.89 * narrow), 0.55 * lid, visible_dark)
                eyes[index] = eye
                feature *= 1 - 0.71 * narrow
            focus = 1
            if foreground is not None:
                focus = _focus_weight(foreground[index])
                focus_total += focus
            if eye > 0:
                # Follow nearby contrast at the original sampling resolution.
                # A strong bright pixel in a dark eye keeps paper between dots.
                edge = _clamp((abs(tones[row + max(0, x - 1)] - tones[row + min(width - 1, x + 1)])
                               + abs(tones[max(0, y - 1) * width + x] - tones[min(height - 1, y + 1) * width + x])) * 2.6)
                contrast = max(contrast, edge)
                shade = shade * (1 - eye) + eye * _clamp((white - tone) / (white - black))
                reflection = max(reflection, eye * _clamp((tone - broad - 0.072) / 0.22)
                                 * _clamp((0.59 - broad) / 0.26))
            if hair is not None:
                hair_weight *= (1 - eye) * _clamp((0.48 - broad) / 0.33)
                hair[index] = hair_weight
            ink[index] = _clamp(
                (shade + (0.19 + 0.10 * feature) * dark_detail - 0.28 * light_detail - 0.62 * reflection)
                * (1 - 0.56 * max(0, narrow - inside))
                + 0.28 * visible_dark
            )
            # Read the rounded float32 ink value back before computing the density.
            focus_scale = 0.055 + 0.945 * focus
            density[index] = (
                (0.009 + 0.65 * ink[index] ** 1.66 + 0.22 * contrast + eye * (0.10 + 0.86 * contrast)
                 + 0.68 * visible_dark)
                * (focus_scale * focus_scale)
                * (1 + feature * (0.6 + 2.0 * contrast) + 2.8 * eye)
                * (1 - 0.76 * hair_weight * (1 - 0.56 * contrast))
            )
    # Keep the unrounded budget sum and the original row-major order.
    fraction = 1
    if foreground is not None:
        # Browser masks end here. Count any extra entries as the original budget loop did.
        for index in range(len(tones), len(foreground)):
            focus_total += _focus_weight(foreground[index])
        fraction = focus_total / len(foreground)
    return density, ink, features, eyes, hair, narrow_eyes, fraction


def _select_sites(width, height, density, features, count, eyes=None):
    random = _random_values().__next__
    candidate_count = CANDIDATE_COUNT if eyes is None else 80000
    columns = max(1, _round_positive(sqrt(candidate_count * width / height)))
    rows = ceil(candidate_count / columns)
    candidates = []
    gap = 0.34 * sqrt(width * height / count)
    for row in range(rows):
        for column in range(columns):
            x = (column + 0.12 + random() * 0.76) * width / columns
            y = (row + 0.12 + random() * 0.76) * height / rows
            index = floor(y) * width + floor(x)
            feature = features[index] if features is not None else 0
            eye = eyes[index] if eyes is not None else 0
            local_gap = gap * (1 - max(0.22 * feature, 0.48 * eye))
            priority = -log1p(-random()) / density[index]
            candidates.append((x, y, local_gap, priority))

    candidates.sort(key=itemgetter(3))
    bins = {}
    across = ceil(width / gap)
    sites = array("d")
    for x, y, local_gap, _ in candidates:
        cell_x = floor(x / gap)
        cell_y = floor(y / gap)
        clear = True
        for row in range(max(0, cell_y - 1), cell_y + 2):
            for column in range(max(0, cell_x - 1), min(across, cell_x + 2)):
                for other_x, other_y, other_gap in bins.get(row * across + column, ()):
                    dx = x - other_x
                    dy = y - other_y
                    limit = min(local_gap, other_gap)
                    if dx * dx + dy * dy < limit * limit:
                        clear = False
                        break
                if not clear:
                    break
            if not clear:
                break
        if clear:
            bins.setdefault(cell_y * across + cell_x, []).append((x, y, local_gap))
            sites.extend((x, y))
            if len(sites) == 2 * count:
                break
    return sites


def _relax_sites(sites, width, height, density, nearest_sites, eyes=None):
    if len(sites) < 6:
        return
    count = len(sites) // 2
    # The coarse grid can align dense iris dots into rows. Use the complete
    # pixel grid for portraits with eye guides so small Voronoi cells get samples.
    stride = 1 if eyes is not None else max(1, ceil(max(width, height) / 360))
    for pass_number in range(4):
        sums = array("d", [0]) * len(sites)
        weights = array("d", [0]) * count
        # The adapter uses the same triangulation and nearest-site tie breaking
        # as existing browser artwork, and returns one index per sampled pixel.
        nearest = iter(nearest_sites(sites, width, height, stride, pass_number).to_py())
        offset = pass_number % stride
        for y in range(offset, height, stride):
            row = y * width
            for x in range(offset, width, stride):
                site = next(nearest)
                weight = density[row + x]
                index = site * 2
                weights[site] += weight
                sums[index] += (x + 0.5) * weight
                sums[index + 1] += (y + 0.5) * weight
        for site, weight in enumerate(weights):
            if weight > 0:
                index = site * 2
                sites[index] += 0.79 * (sums[index] / weight - sites[index])
                sites[index + 1] += 0.79 * (sums[index + 1] / weight - sites[index + 1])
    nearest_sites(sites, width, height, stride, 4)


def sample_pixels(width, height, rgba, foreground, anchors, faces, nearest_sites, eye_guides=()):
    """Return the studio's artwork record, retaining the positions of saved memories."""
    tones = _pixel_tones(width, height, rgba)
    density, ink, features, eyes, hair, narrow_eyes, fraction = _build_density(
        width, height, tones, foreground, faces, eye_guides
    )
    count = max(1800, _round_positive(POINT_COUNT * min(1, 0.49 + fraction)))
    sites = _select_sites(width, height, density, features, count, eyes)
    _relax_sites(sites, width, height, density, nearest_sites, eyes)

    def read_point(x, y):
        column = min(width - 1, floor(x * width))
        row = min(height - 1, floor(y * height))
        index = row * width + column
        point = {"x": x, "y": y, "t": 1 - ink[index]}
        if foreground is not None:
            point["f"] = _focus_weight(foreground[index])
        eye = eyes[index] if eyes is not None else 0
        if eye > 0:
            point["e"] = eye
            point["r"] = 1 / sqrt(1 + 1.55 * eye)
        narrow_eye = narrow_eyes[index] if narrow_eyes is not None else 0
        if narrow_eye > 0:
            point["r"] = max(0.45, point.get("r", 1) * (1 - 0.32 * narrow_eye))
        hair_weight = hair[index] if hair is not None else 0
        if hair_weight > 0:
            point["h"] = hair_weight
        return point

    points = []
    for index in range(0, len(sites), 2):
        point = read_point(sites[index] / width, sites[index + 1] / height)
        strength = (1 - point["t"]) * (0.035 + 0.965 * point.get("f", 1))
        if strength > 0.078:
            points.append(point)
    # Even a blank source can hold a memory.
    if not points:
        points.append(read_point(0.5, 0.5))
    points.sort(key=itemgetter("y", "x"))
    for anchor in anchors:
        points.append(read_point(anchor["x"], anchor["y"]))
    return {"width": width, "height": height, "points": points, "style": "ink"}
