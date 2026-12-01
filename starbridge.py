"""Opt-in adapter for Starbridge's native NovelAI image endpoints."""

import asyncio
import base64
import copy
import io
import json
import math
import secrets
import zipfile
from dataclasses import dataclass
from urllib.parse import urlsplit, urlunsplit

MODELS = {
    "nai-diffusion-4-5-full",
    "nai-diffusion-4-5-curated",
    "nai-diffusion-5-full",
    "nai-diffusion-5-curated",
}
MODEL_ALIASES = {
    "nai45": "nai-diffusion-4-5-full",
    "nai45-curated": "nai-diffusion-4-5-curated",
    "nai5": "nai-diffusion-5-full",
    "nai5-curated": "nai-diffusion-5-curated",
}
SAMPLERS = {
    "k_euler_ancestral",
    "k_euler",
    "k_dpmpp_2s_ancestral",
    "k_dpmpp_2m_sde",
    "k_dpmpp_2m",
    "k_dpmpp_sde",
    "k_dpm_2",
    "k_dpm_2_ancestral",
    "k_lms",
}
NOISE_SCHEDULES = {"native", "karras", "exponential", "polyexponential"}
MAX_PIXELS = 3_145_728
MAX_REFERENCE_BYTES = 20 * 1024 * 1024
MAX_REFERENCE_PIXELS = 36_000_000
MAX_PROMPT_UTF8_BYTES = 51_200
MAX_ZIP_IMAGES = 6
MAX_ZIP_TOTAL_BYTES = 128 * 1024 * 1024
TOOL_ACTIONS = {"bg-removal", "lineart", "sketch", "colorize", "emotion", "declutter"}
EMOTIONS = set(
    "neutral happy sad angry scared surprised tired excited nervous thinking confused shy disgusted smug bored laughing irritated aroused embarrassed worried love determined hurt playful".split()
)


class StarbridgeError(ValueError):
    """A request cannot be submitted safely using the native contract."""

    def __init__(
        self,
        message: str,
        *,
        status_code: int | None = None,
        charged: bool = False,
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.charged = charged


@dataclass
class StarbridgeRequest:
    endpoint: str
    payload: dict


def native_endpoint(base_url: str, operation: str) -> str:
    parsed = urlsplit(base_url.strip())
    if (
        parsed.scheme not in {"https", "http"}
        or not parsed.netloc
        or parsed.username
        or parsed.password
        or parsed.query
        or parsed.fragment
    ):
        raise StarbridgeError("请填写不含查询参数或登录信息的站点地址。")
    path = parsed.path.rstrip("/")
    for suffix in ("/v1/images/generations", "/v1/images/edits", "/v1"):
        if path.endswith(suffix):
            path = path[: -len(suffix)]
            break
    return urlunsplit((parsed.scheme, parsed.netloc, path + "/ai/" + operation, "", ""))


def native_error(body: object, status: int) -> str:
    if isinstance(body, dict):
        error = body.get("error")
        if isinstance(error, dict) and error.get("message"):
            return str(error["message"])
        if body.get("message"):
            return str(body["message"])
    return f"HTTP {status}"


def _image(
    value: str,
    size: tuple[int, int] | None = None,
    *,
    precise: bool = False,
    fit: bool = False,
) -> str:
    from PIL import Image, ImageOps

    try:
        if value.startswith("data:"):
            value = value.split(",", 1)[1]
        if len(value) > ((MAX_REFERENCE_BYTES + 2) // 3) * 4:
            raise ValueError("Reference exceeds 20 MB")
        raw = base64.b64decode(value, validate=True)
        if len(raw) > MAX_REFERENCE_BYTES:
            raise ValueError("Reference exceeds 20 MB")
        with Image.open(io.BytesIO(raw)) as source:
            if source.format not in {"PNG", "JPEG", "WEBP"}:
                raise ValueError("Unsupported reference format")
            if (
                getattr(source, "n_frames", 1) != 1
                or source.width <= 0
                or source.height <= 0
                or source.width * source.height > MAX_REFERENCE_PIXELS
            ):
                raise ValueError("Animated or oversized reference")
            source.load()
            image = source.convert("RGB")
        if precise:
            if image.width > image.height * 1.2:
                size = (1536, 1024)
            elif image.height > image.width * 1.2:
                size = (1024, 1536)
            else:
                size = (1472, 1472)
            canvas = Image.new("RGB", size, "black")
            scale = min(size[0] / image.width, size[1] / image.height)
            image = image.resize(
                (
                    max(1, round(image.width * scale)),
                    max(1, round(image.height * scale)),
                ),
                Image.Resampling.LANCZOS,
            )
            canvas.paste(
                image, ((size[0] - image.width) // 2, (size[1] - image.height) // 2)
            )
            image = canvas
        elif size and image.size != size:
            if fit:
                image = ImageOps.fit(image, size, method=Image.Resampling.LANCZOS)
            else:
                image = image.resize(size, Image.Resampling.LANCZOS)
        output = io.BytesIO()
        image.save(output, format="PNG")
        if output.tell() > MAX_REFERENCE_BYTES:
            raise ValueError("Prepared reference exceeds 20 MB")
        return base64.b64encode(output.getvalue()).decode("ascii")
    except (
        ValueError,
        IndexError,
        OSError,
        TypeError,
        AttributeError,
        Image.DecompressionBombError,
    ) as error:
        raise StarbridgeError(
            "参考图必须是有效的静态 PNG、JPEG 或 WebP 图片，且不超过 20 MB。"
        ) from error


def validate_infill_mask_bytes(
    raw: bytes, *, invert_alpha: bool = False
) -> tuple[bool, str]:
    """Validate raw infill mask image bytes before sending any billable request.

    Checks that the bytes decode as a valid static PNG/JPEG/WEBP image within
    limits and contain at least one repaint pixel (>= 128 after grayscale
    conversion or optional alpha inversion). An all-black mask has zero repaint
    area and would silently behave like an unintended/invalid edit.
    """
    from PIL import Image, ImageOps

    if not isinstance(raw, (bytes, bytearray)) or not raw:
        return False, "蒙版图为空文件。"
    if len(raw) > MAX_REFERENCE_BYTES:
        return False, "蒙版图超过 20 MB 大小限制。"
    try:
        with Image.open(io.BytesIO(raw)) as source:
            if source.format not in {"PNG", "JPEG", "WEBP"}:
                return False, "蒙版图必须是静态 PNG、JPEG 或 WebP 图片。"
            if (
                getattr(source, "n_frames", 1) != 1
                or source.width <= 0
                or source.height <= 0
                or source.width * source.height > MAX_REFERENCE_PIXELS
            ):
                return False, "蒙版图尺寸无效、超限或为动态图片。"
            source.load()
            if invert_alpha and "A" in source.getbands():
                mask = ImageOps.invert(source.getchannel("A"))
            else:
                mask = source.convert("L")
        extrema = mask.getextrema()
        if not extrema or extrema[1] < 128:
            return False, "蒙版图未包含任何可重绘区域（全黑/空蒙版）。"
        return True, ""
    except (
        ValueError,
        IndexError,
        OSError,
        TypeError,
        AttributeError,
        Image.DecompressionBombError,
    ):
        return False, "蒙版图无法解码，请提供有效的静态 PNG、JPEG 或 WebP 图片。"


def prepare_infill_mask(
    value: str, size: tuple[int, int], *, invert_alpha: bool = False
) -> str:
    """Validate and prepare a grayscale PNG mask for NovelAI native infill.

    NovelAI's ``infill`` action treats white (255) as the region to repaint and
    black (0) as the preserved region. When ``invert_alpha=True`` is passed for
    OpenAI-style RGBA masks (transparent = repaint), the alpha channel is
    inverted into that grayscale convention.

    When the target aspect ratio differs from the mask's aspect ratio, the mask
    is center-cropped to match the source image's ``ImageOps.fit`` framing and
    resized with ``Image.Resampling.NEAREST`` so binary boundaries stay crisp
    without introducing intermediate gray levels or spatial drift.
    """
    from PIL import Image, ImageOps

    try:
        if (
            not isinstance(size, tuple)
            or len(size) != 2
            or any(
                isinstance(dim, bool) or not isinstance(dim, int) or dim <= 0
                for dim in size
            )
        ):
            raise ValueError("Invalid target mask size")
        if value.startswith("data:"):
            value = value.split(",", 1)[1]
        if len(value) > ((MAX_REFERENCE_BYTES + 2) // 3) * 4:
            raise ValueError("Mask exceeds 20 MB")
        raw = base64.b64decode(value, validate=True)
        if not raw or len(raw) > MAX_REFERENCE_BYTES:
            raise ValueError("Mask is empty or exceeds 20 MB")
        with Image.open(io.BytesIO(raw)) as source:
            if source.format not in {"PNG", "JPEG", "WEBP"}:
                raise ValueError("Unsupported mask format")
            if (
                getattr(source, "n_frames", 1) != 1
                or source.width <= 0
                or source.height <= 0
                or source.width * source.height > MAX_REFERENCE_PIXELS
            ):
                raise ValueError("Animated or oversized mask")
            source.load()
            if invert_alpha and "A" in source.getbands():
                mask = ImageOps.invert(source.getchannel("A"))
            else:
                mask = source.convert("L")
        if mask.size != size:
            # Mirror the source image's center-crop aspect fit before nearest-
            # neighbor scaling so painted regions stay 1:1 aligned on ratio changes.
            mask = ImageOps.fit(mask, size, method=Image.Resampling.NEAREST)
        mask = mask.point(lambda px: 255 if px >= 128 else 0, mode="L")
        extrema = mask.getextrema()
        if not extrema or extrema[1] == 0:
            raise StarbridgeError(
                "蒙版图未包含任何可重绘区域（全黑或裁切后为空），未提交局部重绘。"
            )
        output = io.BytesIO()
        mask.save(output, format="PNG")
        if output.tell() > MAX_REFERENCE_BYTES:
            raise ValueError("Prepared mask exceeds 20 MB")
        return base64.b64encode(output.getvalue()).decode("ascii")
    except StarbridgeError:
        raise
    except (
        ValueError,
        IndexError,
        OSError,
        TypeError,
        AttributeError,
        Image.DecompressionBombError,
    ) as error:
        raise StarbridgeError(
            "蒙版图必须是有效的静态 PNG、JPEG 或 WebP 图片，且不超过 20 MB。"
        ) from error


def _validate_generation(params: dict, prompt: str, width: int, height: int) -> None:
    """Check the native generation contract before paid reference encoding."""
    if width < 64 or height < 64 or width % 64 or height % 64:
        raise StarbridgeError("生图宽高必须至少为 64，且为 64 的整数倍。")
    if width * height > MAX_PIXELS:
        raise StarbridgeError(
            f"NovelAI 生图面积不能超过 {MAX_PIXELS} 像素，请减小尺寸。"
        )
    if params.get("sampler", "k_euler_ancestral") not in SAMPLERS:
        raise StarbridgeError(
            "当前采样器不受 V4.5/V5 支持，请选择 Euler、DPM++、DPM2 或 LMS。"
        )
    if params.get("noise_schedule", "karras") not in NOISE_SCHEDULES:
        raise StarbridgeError(
            "噪声计划请选择 native、karras、exponential 或 polyexponential。"
        )
    texts = [prompt, params.get("negative_prompt", "")]
    for key in ("v4_prompt", "v4_negative_prompt"):
        block = params.get(key)
        caption = block.get("caption", {}) if isinstance(block, dict) else {}
        if not isinstance(caption, dict):
            continue
        texts.append(caption.get("base_caption", ""))
        for item in caption.get("char_captions", []):
            if isinstance(item, dict):
                texts.append(item.get("char_caption", ""))
    if any(
        isinstance(text, str) and len(text.encode("utf-8")) >= MAX_PROMPT_UTF8_BYTES
        for text in texts
    ):
        raise StarbridgeError(
            f"每段正负提示词和角色提示词必须小于 {MAX_PROMPT_UTF8_BYTES} 个 UTF-8 字节。"
        )


async def prepare_starbridge_request(
    session,
    base_url: str,
    payload: dict,
    *,
    headers: dict,
    timeout,
    image_model: str | None = None,
) -> StarbridgeRequest:
    """Validate all inputs before performing any billable Vibe encoding."""
    endpoint = native_endpoint(base_url, "generate-image")
    model = (
        image_model
        if payload.get("model") == "director-tools"
        else payload.get("model")
    )
    model = MODEL_ALIASES.get(model, model)
    if model not in MODELS:
        raise StarbridgeError(
            "星桥适配仅支持 V4.5/V5 的 Full、Curated 生图型号，请检查模型设置。"
        )
    try:
        width, height = (int(value) for value in payload["size"].split("x", 1))
    except (KeyError, AttributeError, TypeError, ValueError) as error:
        raise StarbridgeError("请使用有效的像素尺寸，例如 832x1216。") from error
    count = payload.get("n", 1)
    maximum = 6 if width * height <= 393216 else 4
    if (
        isinstance(count, bool)
        or not isinstance(count, int)
        or not 1 <= count <= maximum
    ):
        raise StarbridgeError(
            f"当前尺寸每次支持 1–{maximum} 张，请调整生成数量或尺寸。"
        )
    params = copy.deepcopy(payload.get("parameters", {}))
    action = payload.get("action", "generate")
    prompt = payload.get("prompt", "")
    if payload.get("model") == "director-tools":
        from PIL import Image

        if action not in TOOL_ACTIONS or count != 1:
            raise StarbridgeError("图片处理请选择支持的动作，并将生成数量设为 1。")
        image_data = await asyncio.to_thread(_image, params.get("image", ""))
        with Image.open(io.BytesIO(base64.b64decode(image_data))) as image:
            width, height = image.size
        if action == "emotion":
            prefix, _, detail = prompt.partition(";;")
            artists, comma, mood = prefix.rpartition(",")
            mood = (mood if comma else prefix).strip()
            if mood in EMOTIONS:
                prompt = (
                    mood
                    + ";;"
                    + ", ".join(part for part in (artists.strip(), detail) if part)
                )
            else:
                prompt = "neutral;;" + prompt
        body = {
            "model": model,
            "req_type": action,
            "image": image_data,
            "width": width,
            "height": height,
            "prompt": prompt,
        }
        if action in {"colorize", "emotion"}:
            body["defry"] = 0
        return StarbridgeRequest(native_endpoint(base_url, "augment-image"), body)

    precise = params.get("director_reference_images", [])
    vibes = params.get("reference_image_multiple", [])
    if precise and vibes:
        raise StarbridgeError("精准参考和 Vibe 不能在同一次请求中使用。")
    if model.startswith("nai-diffusion-5-"):
        if vibes:
            raise StarbridgeError(
                "V5 暂不支持 Vibe 参考；请明确选择 V4.5，或使用精准参考/图生图。"
            )
        if params.get("noise_schedule", "karras") != "karras":
            raise StarbridgeError("V5 仅支持 Karras 噪声计划，请调整设置。")
    for required, optional in (
        (
            (
                "reference_image_multiple",
                "reference_strength_multiple",
                "reference_information_extracted_multiple",
            ),
            (),
        ),
        (
            (
                "director_reference_images",
                "director_reference_descriptions",
                "director_reference_strength_values",
                "director_reference_information_extracted",
            ),
            ("director_reference_secondary_strength_values",),
        ),
    ):
        keys = required + optional
        arrays = [params[key] for key in keys if key in params]
        if arrays and (
            any(not isinstance(value, list) for value in arrays)
            or len(arrays[0]) > 8
            or any(len(value) != len(arrays[0]) for value in arrays)
            or (bool(arrays[0]) and any(key not in params for key in required))
        ):
            raise StarbridgeError("参考图及逐图参数必须按顺序对应，且最多 8 张。")
    for key in (
        "reference_strength_multiple",
        "reference_information_extracted_multiple",
    ):
        for amount in params.get(key, []):
            if (
                isinstance(amount, bool)
                or not isinstance(amount, (int, float))
                or not math.isfinite(amount)
                or not 0 <= amount <= 1
            ):
                raise StarbridgeError(
                    "参考图的信息提取和强度必须是 0 到 1 之间的有效数值。"
                )
    if precise:
        for description in params.get("director_reference_descriptions", []):
            caption = (
                description.get("caption") if isinstance(description, dict) else None
            )
            if (
                not isinstance(caption, dict)
                or not isinstance(caption.get("base_caption"), str)
                or not caption["base_caption"].strip()
            ):
                raise StarbridgeError("精准参考描述必须包含 caption.base_caption。")
        if not model.startswith("nai-diffusion-5-"):
            for key in (
                "director_reference_strength_values",
                "director_reference_secondary_strength_values",
            ):
                for amount in params.get(key, []):
                    if (
                        isinstance(amount, bool)
                        or not isinstance(amount, (int, float))
                        or not math.isfinite(amount)
                        or not 0 <= amount <= 1
                    ):
                        raise StarbridgeError(
                            "参考图的信息提取和强度必须是 0 到 1 之间的有效数值。"
                        )
            if any(
                isinstance(amount, bool) or amount != 1
                for amount in params.get("director_reference_information_extracted", [])
            ):
                raise StarbridgeError("精准参考的信息提取参数必须为 1.0。")
    _validate_generation(params, prompt, width, height)

    params.update(width=width, height=height, n_samples=count)
    params.setdefault("seed", secrets.randbits(32))
    params.setdefault("params_version", 3)
    params.setdefault("noise_schedule", "karras")
    params.setdefault(
        "v4_prompt",
        {
            "caption": {"base_caption": prompt, "char_captions": []},
            "use_coords": False,
            "use_order": True,
        },
    )
    caption = params["v4_prompt"].get("caption", {})
    characters = caption.get("char_captions", [])
    if model.startswith("nai-diffusion-4-5-") and len(characters) < 2:
        params["v4_prompt"]["use_coords"] = False
    params.setdefault(
        "v4_negative_prompt",
        {
            "caption": {
                "base_caption": params.get("negative_prompt", ""),
                "char_captions": [
                    {"char_caption": "", "centers": item.get("centers", [])}
                    for item in characters
                ],
            }
        },
    )
    params.pop("characterPrompts", None)
    params.pop("use_coords", None)
    if action == "img2img":
        params["image"] = await asyncio.to_thread(
            _image, payload.get("image", ""), (width, height), fit=True
        )
        params.setdefault("strength", 0.7)
        params.setdefault("noise", 0)
    elif action == "infill":
        raw_image = payload.get("image") or params.get("image") or ""
        raw_mask = payload.get("mask") or params.get("mask") or ""
        if not raw_image or not raw_mask:
            raise StarbridgeError("局部重绘（infill）必须同时提供原图与蒙版图。")
        params["image"] = await asyncio.to_thread(
            _image, raw_image, (width, height), fit=True
        )
        params["mask"] = await asyncio.to_thread(
            prepare_infill_mask,
            raw_mask,
            (width, height),
            invert_alpha=bool(payload.get("invert_mask_alpha", False)),
        )
        params.setdefault("strength", 0.7)
        params.setdefault("noise", 0)
        params.setdefault("add_original_image", True)
    elif action != "generate":
        raise StarbridgeError("当前操作未提供对应的原生请求参数。")
    if precise:
        params["director_reference_images"] = [
            await asyncio.to_thread(_image, value, precise=True) for value in precise
        ]
        if model.startswith("nai-diffusion-5-"):
            # Upstream V5 precise reference requires information_extracted=1,
            # secondary_strength_values=0, and finite strength_values in [0, 5].
            count_refs = len(params["director_reference_images"])
            strengths = params.get("director_reference_strength_values")
            if not isinstance(strengths, list) or len(strengths) != count_refs:
                strengths = [1.0] * count_refs
            validated_strengths: list[float] = []
            for item in strengths:
                if isinstance(item, bool):
                    raise StarbridgeError(
                        "V5 精准参考强度须为 0 到 5 的有限数值。"
                    )
                try:
                    value = float(item)
                except (TypeError, ValueError) as exc:
                    raise StarbridgeError(
                        "V5 精准参考强度须为 0 到 5 的有限数值。"
                    ) from exc
                if not math.isfinite(value) or not (0.0 <= value <= 5.0):
                    raise StarbridgeError(
                        "V5 精准参考强度须为 0 到 5 的有限数值。"
                    )
                validated_strengths.append(value)
            params["director_reference_strength_values"] = validated_strengths
            params["director_reference_information_extracted"] = [1] * count_refs
            params["director_reference_secondary_strength_values"] = [0] * count_refs
    if vibes:
        # Read every image before the first paid request; a malformed later
        # reference must not leave the user with earlier encoding charges.
        images = [await asyncio.to_thread(_image, value) for value in vibes]
        information = params.get(
            "reference_information_extracted_multiple", [0.7] * len(images)
        )
        encoded = []
        for image, amount in zip(images, information):
            body = {"model": model, "image": image, "information_extracted": amount}
            async with session.post(
                native_endpoint(base_url, "encode-vibe"),
                json=body,
                headers={**headers, "Accept": "application/binary"},
                timeout=timeout,
                allow_redirects=False,
            ) as response:
                raw = await response.read()
                if response.status >= 300:
                    try:
                        detail = json.loads(raw)
                    except (ValueError, UnicodeError):
                        detail = None
                    completed = (
                        f"（此前 {len(encoded)} 张编码已完成并可能计费）"
                        if encoded
                        else ""
                    )
                    raise StarbridgeError(
                        "Vibe 编码失败"
                        + completed
                        + "，未提交生图："
                        + native_error(detail, response.status),
                        status_code=response.status,
                        charged=bool(encoded),
                    )
                if not raw:
                    raise StarbridgeError(
                        "Vibe 编码结果为空，未继续生图。",
                        charged=bool(encoded),
                    )
                encoded.append(base64.b64encode(raw).decode("ascii"))
        params["reference_image_multiple"] = encoded
    return StarbridgeRequest(
        endpoint,
        {"model": model, "input": prompt, "action": action, "parameters": params},
    )


def normalize_starbridge_response(body: object) -> dict:
    """Adapt official images[].image without downloading site-hosted URLs."""
    images = body.get("images", []) if isinstance(body, dict) else []
    if not isinstance(images, list):
        return {"data": []}
    return {
        "data": [
            {"b64_json": image["image"]}
            for image in images
            if isinstance(image, dict)
            and isinstance(image.get("image"), str)
            and image["image"]
        ]
    }


ZIP_MAGIC = b"PK\x03\x04"


def _is_supported_image_bytes(data: bytes) -> bool:
    """Check PNG, JPEG, or WebP magic headers so disguised entries are ignored."""
    if data[:8] == b"\x89PNG\r\n\x1a\n" or data[:3] == b"\xff\xd8\xff":
        return True
    return len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP"


def extract_zip_images(raw: bytes) -> list[bytes]:
    """Extract image entries from a NovelAI native ZIP response with bomb limits.

    部分中转（如星渊 /ai/generate-image）原样透传官方二进制 ZIP，其中除
    PNG/JPEG/WebP 图片外还可能带 metadata 等非图片文件，这里按文件魔数过滤，
    并流式限制最大条目数与解压总字节数以防 ZIP 炸弹。
    """
    images: list[bytes] = []
    total_bytes = 0
    try:
        with zipfile.ZipFile(io.BytesIO(raw)) as zf:
            files = [info for info in zf.infolist() if not info.is_dir()]
            if (
                not files
                or sum(info.file_size for info in files) > MAX_ZIP_TOTAL_BYTES
            ):
                raise ValueError("Invalid image archive")
            for info in files:
                chunks: list[bytes] = []
                with zf.open(info) as member:
                    while True:
                        chunk = member.read(1024 * 1024)
                        if not chunk:
                            break
                        total_bytes += len(chunk)
                        if total_bytes > MAX_ZIP_TOTAL_BYTES:
                            raise ValueError("Image archive exceeds maximum total bytes")
                        chunks.append(chunk)
                data = b"".join(chunks)
                if _is_supported_image_bytes(data):
                    images.append(data)
                    if len(images) > MAX_ZIP_IMAGES:
                        raise ValueError("Too many images in archive")
        if not images:
            raise ValueError("No valid images found in archive")
        return images
    except (zipfile.BadZipFile, ValueError, RuntimeError, OSError) as error:
        raise StarbridgeError("NovelAI 返回的图片压缩包无效。") from error
