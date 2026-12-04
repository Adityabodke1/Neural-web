"""Free-tier image & video generation providers.

Only providers with a real zero-cost path are listed. Some need a free API key
(which the user pastes in the app); Pollinations also has a no-key classic image
endpoint that is rate-limited. Nothing here claims free access that the provider
does not document.
"""
from __future__ import annotations

MEDIA_PROVIDERS: list[dict] = [
    {
        "id": "pollinations",
        "name": "Pollinations",
        "kinds": ["image", "video"],
        "base_url": "https://gen.pollinations.ai",
        "keys_url": "https://enter.pollinations.ai/keys",
        "notes": (
            "Free credits via quests; key required for gen.pollinations.ai. "
            "The classic image endpoint works without a key but is rate-limited."
        ),
        "free_tier": True,
        "free_tier_source": "https://enter.pollinations.ai",
        "models": {
            "image": [
                {"id": "black-forest-labs/flux.1-schnell", "label": "FLUX.1 schnell (fast)"},
                {"id": "google/gemini-2.5-flash-image", "label": "Gemini 2.5 Flash Image"},
                {"id": "qwen/qwen-image", "label": "Qwen Image"},
                {"id": "black-forest-labs/flux.2-klein-4b", "label": "FLUX.2 klein"},
            ],
            "video": [
                {"id": "google/veo-3.1-fast", "label": "Veo 3.1 Fast"},
                {"id": "alibaba/wan-2.2-fast", "label": "Wan 2.2 Fast"},
                {"id": "bytedance/seedance-2.0-fast", "label": "Seedance 2.0 Fast"},
                {"id": "lightricks/ltx-2.5-fast", "label": "LTX 2.5 Fast"},
            ],
        },
    },
    {
        "id": "huggingface",
        "name": "Hugging Face",
        "kinds": ["image", "video"],
        "base_url": "https://router.huggingface.co",
        "keys_url": "https://huggingface.co/settings/tokens",
        "notes": (
            "Free monthly Inference Providers credits. The token needs the "
            "'Inference Providers' permission (read is not enough)."
        ),
        "free_tier": True,
        "free_tier_source": "https://huggingface.co/docs/inference-providers",
        "models": {
            "image": [
                {"id": "stabilityai/stable-diffusion-3-medium-diffusers",
                 "label": "Stable Diffusion 3 Medium"},
                {"id": "black-forest-labs/FLUX.1-schnell", "label": "FLUX.1 schnell"},
                {"id": "Qwen/Qwen-Image", "label": "Qwen Image"},
            ],
            "video": [
                {"id": "Wan-AI/Wan2.2-TI2V-5B", "label": "Wan 2.2 TI2V 5B"},
                {"id": "Lightricks/LTX-Video-0.9.8-13B-distilled",
                 "label": "LTX Video distilled"},
                {"id": "tencent/HunyuanVideo", "label": "HunyuanVideo"},
            ],
        },
    },
    {
        "id": "together",
        "name": "Together AI",
        "kinds": ["image"],
        "base_url": "https://api.together.xyz/v1",
        "keys_url": "https://api.together.xyz/settings/api-keys",
        "notes": "FLUX.1 schnell Free is a zero-cost image model on Together.",
        "free_tier": True,
        "free_tier_source": "https://api.together.xyz/models",
        "models": {
            "image": [
                {"id": "black-forest-labs/FLUX.1-schnell-Free",
                 "label": "FLUX.1 schnell Free"},
            ],
            "video": [],
        },
    },
]

BY_ID = {p["id"]: p for p in MEDIA_PROVIDERS}


def providers_for(kind: str) -> list[dict]:
    return [p for p in MEDIA_PROVIDERS if kind in p["kinds"]]
