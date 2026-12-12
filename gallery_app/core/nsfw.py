"""NSFW 关键词判定。

规则只提供「默认值」，人工标记（写库时 nsfw_src='manual'）优先，
所以放宽规则不会推翻用户已经做过的判断。
"""

from __future__ import annotations

import re

# 强信号：出现即判定为敏感。全部带词边界，避免 sextet / sussex 这类误命中。
_STRONG_EN = [
    r"nsfw",
    r"explicit",
    r"uncensored",
    r"nude",
    r"naked",
    r"nipples?",
    r"areolae?",
    r"pussy",
    r"vagina",
    r"penis",
    r"cum",
    r"semen",
    r"sex",
    r"breasts?",
    r"boobs",
    r"topless",
    r"lingerie",
    r"panties",
    r"bondage",
    r"masturbation",
    r"handjob",
    r"fellatio",
    r"cunnilingus",
    r"orgasm",
    r"ahegao",
    r"lewd",
    r"hentai",
    r"ecchi",
    # 补漏：这些词在真实提示词里很常见，原来全挂在列表外；
    # nudity 与 nude 不同词形，cleavage/underboob/sideboob 属明确暴露。
    r"nudity",
    r"sexual",
    r"cleavage",
    r"underboobs?",
    r"sideboobs?",
    r"see[\s-]?through",
    r"erotic",
]

# 中文提示词也偶有出现。这里**不再用裸字**匹配：
# 「露出」「淫」这类单字/短词会误伤正常提示词（露出笑容、淫雨、淫靡的花园……），
# 改成带宾语的短语，命中率更准且不牺牲覆盖。
_STRONG_ZH = [
    "色情",
    "裸体",
    "裸照",
    "性交",
    "性器",
    "无码",
    "露出胸部",
    "露出乳房",
    "露出下体",
    "露出私处",
    "露出臀部",
    "淫乱",
    "淫荡",
    "淫靡",
    "淫语",
]

_PATTERN = re.compile(
    r"\b(?:" + "|".join(_STRONG_EN) + r")\b|(?:" + "|".join(_STRONG_ZH) + r")",
    re.IGNORECASE,
)


def judge(prompt: str) -> bool:
    """按提示词判断是否敏感。空提示词一律视为安全。"""
    if not prompt:
        return False
    return bool(_PATTERN.search(prompt))


def keywords() -> list[str]:
    """给前端「为什么被判为 NSFW」提示用。"""
    return list(_STRONG_EN) + list(_STRONG_ZH)
