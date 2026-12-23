---
title: "Anthropic造出了\"太危险\"的模型，但转手送给了11家巨头"
pubDatetime: 2026-04-08T00:00:00+08:00
description: "Claude Mythos编程能力碾压Opus 4.6却不对外发布，Anthropic联合11家巨头启动Project Glasswing保护关键软件安全，与此同时Claude连续三天宕机遭开发者怒喷——4月8日AI速报"
tags:
  - "AI"
  - "Anthropic"
  - "Claude"
  - "网络安全"
  - "news"
ogImage: "/images/posts/anthropic-mythos-project-glasswing-dangerous-model-security-2026-04-08/cover.png"
---

![cover](https://oss.suyang.site/obsidian/2026-04-08/assets/2026-04-08-Anthropic%E9%80%A0%E5%87%BA%E5%A4%AA%E5%8D%B1%E9%99%A9%E7%9A%84%E6%A8%A1%E5%9E%8B/cover.png)

Anthropic造出了一只"猛兽"，然后把它关进了笼子。

但笼子的钥匙，他们送给了苹果、谷歌、微软、亚马逊……

---

## 01｜Claude Mythos：Anthropic造出了"太危险"的模型

![01 mythos](https://oss.suyang.site/obsidian/2026-04-08/assets/2026-04-08-Anthropic%E9%80%A0%E5%87%BA%E5%A4%AA%E5%8D%B1%E9%99%A9%E7%9A%84%E6%A8%A1%E5%9E%8B/01-mythos.png)

Anthropic昨天干了一件很"Anthropic"的事：

他们发布了编程能力最强的模型，然后说：**这东西太危险，普通用户不能用。**

这不是营销噱头。

SWE-bench Verified测试，**Mythos拿到93.9%**，碾压Opus 4.6的80.8%。SWE-bench Pro更夸张：77.8%对53.4%。

差距不是一点点。

那为什么不让用？

Anthropic的官方说法是：这个模型能发现、复现并利用真实世界的软件漏洞。**它不仅会写代码，还能"抓虫"——而且抓的是零日漏洞。**

换句话说，它既是最好的程序员，也是最好的黑客。

所以Anthropic把它锁进了笼子，只开放给特定合作伙伴。

---

## 02｜Project Glasswing：Anthropic把"猛兽"送给了11家巨头

![02 glasswing](https://oss.suyang.site/obsidian/2026-04-08/assets/2026-04-08-Anthropic%E9%80%A0%E5%87%BA%E5%A4%AA%E5%8D%B1%E9%99%A9%E7%9A%84%E6%A8%A1%E5%9E%8B/02-glasswing.png)

Claude Mythos不能给普通人用，但可以给苹果、谷歌、微软、亚马逊、NVIDIA、思科、摩根大通……

这11家公司，加上Linux基金会，组成了**Project Glasswing**。

目标很明确：**用AI保护全球最关键的基础设施。**

Anthropic承诺提供**1亿美元的使用额度**和400万美元捐款，支持开源安全组织。参与项目的组织超过40个。

定价也不便宜：每百万token输入25美元、输出125美元。比普通模型贵得多。

但问题是：**如果AI能攻击，AI也能防御。**

这就是Project Glasswing的逻辑。Anthropic把"猛兽"交给防御方，让他们领先攻击者一步。

> 📌 **对你意味着什么**：如果你关注网络安全，这可能是AI时代防御范式的转折点。以后"攻防对抗"可能变成"AI对AI"。

---

## 03｜Claude连续三天宕机：一边赚钱一边翻车

![03 outage](https://oss.suyang.site/obsidian/2026-04-08/assets/2026-04-08-Anthropic%E9%80%A0%E5%87%BA%E5%A4%AA%E5%8D%B1%E9%99%A9%E7%9A%84%E6%A8%A1%E5%9E%8B/03-outage.png)

讽刺的是，就在Anthropic宣布年收入突破300亿美元、发布最强模型的同时，Claude的服务连续三天翻车。

**4月6日15:45**，Claude.ai开始出现登录错误。

15分钟后，Claude Code也挂了。

90分钟后服务恢复，但用户怒了。

Reddit和GitHub上，开发者集体吐槽：

- "这家公司成了笑话"
- "与其天天推新功能，不如先把基础服务做稳定"
- 有人把Claude的使用比例从80%降到了20%

这不是Anthropic第一次宕机。3月2日、3月3日、3月18日……今年已经至少四次大规模中断。

讽刺的是，用户一边骂，一边还在用。**因为替代品也没有更好。**

---

## 04｜红熊AI融资2.1亿：物理AI赛道获资本加码

![04 funding](https://oss.suyang.site/obsidian/2026-04-08/assets/2026-04-08-Anthropic%E9%80%A0%E5%87%BA%E5%A4%AA%E5%8D%B1%E9%99%A9%E7%9A%84%E6%A8%A1%E5%9E%8B/04-funding.png)

巨头们在卷大模型，创业公司在卷"物理AI"。

红熊AI昨天宣布完成**2.1亿元A轮融资**，投后估值超过15亿元。华禹创投领投，老股东跟投，创始团队以本轮估值跟投3000万元。

他们的技术路线很特别：**记忆科学+全模态大模型。**

目标是让AI具备"情节记忆"能力——不只是记住数据，而是记住"什么时候发生了什么"。

这和物理AI有什么关系？

想象一个机器人，它不仅知道"前方有障碍物"，还能记住"上次在这里撞到过墙"。这种"经验复用"能力，是当前AI的短板。

红熊AI计划2027年在港交所递表，2028年正式上市。

---

## 写在最后

一边发布"太危险"的模型，一边连续三天宕机。

Anthropic这周的操作，让人有点摸不着头脑。

但仔细想想，这不就是AI行业的缩影吗？技术在狂奔，基础设施还在原地打转。
