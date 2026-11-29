# 字体与授权（请选一套）

本目录有两种拉丁显示字体，**代码默认用方案 A**，方案 B 的文件也随仓库提供，切换只需改两行 CSS。

| 方案 | 字体 | 字重 | 授权 | 文件 |
|---|---|---|---|---|
| **A（默认）** | Poppins | 300 / 500 / 800 | SIL OFL 1.1，可自由再分发 | `Poppins-*.woff2` + `OFL-Poppins.txt` |
| | Barlow Condensed | 500 / 600 / 700 | SIL OFL 1.1，可自由再分发 | `BarlowCondensed-*.woff2` + `OFL-BarlowCondensed.txt` |
| **B（原设计稿）** | Gilroy | 300 / 500 / 800 | **商业字体**（Radomir Tinkov），公开再分发需自备授权 | `Gilroy-*.woff2` |
| | Novecento | 500 / 600 / 700 | **商业字体**（Jan Tonellato），公开再分发需自备授权 | `Novecento-*.woff2` |

中文字形两套方案都由 `HarmonyOS Sans SC` 承担（华为免费商业授权，允许随项目再分发）。

## 怎么切

`pages/console/zmd/tokens.css` 的 `:root` 里，注释掉方案 A、启用方案 B 的两行即可：

```css
/* 方案 A（默认） */
--font-latin: "Poppins", "Helvetica Neue", Arial, sans-serif;
--font-display: "Barlow Condensed", "Poppins", "HarmonyOSSC", sans-serif;

/* 方案 B（原设计稿，商业字体） */
/* --font-latin: "Gilroy", "Helvetica Neue", Arial, sans-serif; */
/* --font-display: "Novecento", "Gilroy", "HarmonyOSSC", sans-serif; */
```

## 取舍

- **A**：授权干净，字形与 B 接近（Poppins ≈ Gilroy 的几何无衬线，Barlow Condensed ≈ Novecento 的窄体）；
  实测标题区几乎看不出差别。
- **B**：与原设计稿完全一致，但把商业字体提交进公开 MIT 仓库属于再分发，需要你这边确认授权；
  若不确定，删掉这 6 个文件即可，方案 A 不依赖它们。

两套的 `@font-face` 都写在 `tokens.css` 里，只声明不引用不会下载对应文件，所以同时保留不影响加载性能
（实测默认方案下浏览器只加载 HarmonyOS SC + Poppins + Barlow Condensed）。
