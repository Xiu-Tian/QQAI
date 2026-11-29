<div align="center">

# QQAI

**一个住在你自己服务器上的 QQ 机器人**

自带 QQ 号、自定义人格、会看群聊、会接话、会记事<br>
一条命令装完，不用懂 Docker，不用装 Python

[![Deploy](https://img.shields.io/badge/一键部署-15_步全自动-2ea44f?style=for-the-badge)](#-安装)
[![Platform](https://img.shields.io/badge/系统-Ubuntu_22%2F24_·_Debian_12-0078d4?style=for-the-badge)](#-开始之前)
[![Arch](https://img.shields.io/badge/架构-x86__64-orange?style=for-the-badge)](#-开始之前)
[![License](https://img.shields.io/badge/许可-自用随意-lightgrey?style=for-the-badge)](#-许可)

</div>

---

## 📖 这是什么

QQAI 把这些东西**打包成一条命令**：

<div align="center">

| 🧠 机器人框架 | 💬 QQ 客户端 | 🖥️ 网页控制台 | 🔒 固定版 QQ |
|:---:|:---:|:---:|:---:|
| AstrBot | SnowLuma | 一键扫码 + 对话管理 | 3.2.32-52194 |

</div>

装完之后，你的机器人有自己的 QQ 号、自己的性格，能看群聊、能接话、能记事。<br>
**人格随便改** —— 温柔、高冷、毒舌、中二，全看你写什么。

---

## ✅ 开始之前

先确认这三样齐了，缺一样都装不成。

| 你需要 | 要求 | 去哪弄 |
|:---|:---|:---|
| 🖥️ **一台服务器** | Ubuntu 22.04 / 24.04 或 Debian 12<br>**x86_64**，2 核 4G 起，硬盘 15G | 阿里云 / 腾讯云 / 华为云 / 甲骨文 |
| 💬 **一个 QQ 号** | 专门给机器人用，最好是小号<br>手机能扫码登录 | 自己注册 |
| 🔑 **一个模型 API** | 任意 OpenAI 兼容接口<br>地址 + Key | DeepSeek / 通义 / Kimi / 中转站 |

> [!WARNING]
> **ARM 服务器装不了**。QQ 客户端只有 x86_64 版本。<br>
> 部分甲骨文免费机器是 ARM 架构，买之前看清楚。

---

## 🚀 安装

### 方式一：从 GitHub 拉（推荐）

```bash
git clone https://github.com/Xiu-Tian/qqai.git
cd qqai
sudo bash install.sh --admin-qq 你的QQ号
```

> [!NOTE]
> `--admin-qq` 会写进人格卡，作为机器人的"主人"。不填也行，装完在控制台里设。<br>
> **QQ 客户端包（254MB）会自动从 Releases 下载**，不用提前准备。

### 方式二：离线整包（QQ 包已塞好）

适合**服务器连不上 GitHub** 的情况。

**第 1 步** —— 把 `qqai-final.tar.gz` 传到服务器，任选一种：

<details>
<summary><b>🖱️ 宝塔面板</b>（最简单的图形界面）</summary>

面板 → **文件** → 进入 `/root` → 点 **上传** → 选中压缩包
</details>

<details>
<summary><b>🖥️ FinalShell / Xshell</b>（拖拽即可）</summary>

直接把这个文件**拖进终端窗口**，它会自动开始上传
</details>

<details>
<summary><b>⌨️ Windows 命令行</b>（在下载目录按住 Shift + 右键 → 在此处打开 PowerShell）</summary>

```powershell
scp .\qqai-final.tar.gz root@你的服务器IP:/root/
```
</details>

**第 2 步** —— SSH 登录服务器，粘贴这一条：

```bash
cd /root && tar -xzf qqai-final.tar.gz && cd qqai && bash install.sh
```

---

### 安装过程中会看到什么

从 `[1/15]` 跑到 `[15/15]`，每步打一个 ✓：

```text
[1/15]  检查这台机器合不合格
[2/15]  安装基础工具
[3/15]  安装 Docker
[4/15]  安装 Docker Compose
[5/15]  安装 Node.js
[6/15]  准备固定版 QQ 客户端
[7/15]  拉取容器镜像（最慢的一步）
[8/15]  生成配置和口令
[9/15]  初始化数据目录
[10/15] 装插件、默认配置、人格卡
[11/15] 安装固定版 QQ
[12/15] 启动服务
[13/15] 安装网页控制台
[14/15] 开放端口、装守护
[15/15] 收尾自检
```

**全程 5~10 分钟，中间不用管。**

装完屏幕上会出现一个方框，长这样：

```text
╔══════════════════════════════════════════════════════════╗
║  装好了！  用时约 6 分钟
╚══════════════════════════════════════════════════════════╝

  控制台   http://你的IP:18990
           账号 admin   口令 abcd1234

  扫码页   http://你的IP:6081/vnc.html
           密码 xyz789
```

> [!TIP]
> **截图存下来**。忘了就 SSH 里敲 `qqai`，随时再看一遍。

想自定义端口或管理员：

```bash
sudo bash install.sh --port 18990 --vnc-port 6081 --admin-qq 123456789
```

---

## ⚙️ 装完做三件事

### 1️⃣ 登录 QQ

浏览器打开 **扫码页** `http://你的服务器IP:6081/vnc.html`，密码在装完的方框里。

里面是一台虚拟桌面，QQ 已经开着 —— **用手机 QQ 扫码登录**。

> [!TIP]
> 手机浏览器也能打开这个页面，扫码更方便。<br>
> 登录后**别关窗口**，让它挂着。

### 2️⃣ 填模型 API

打开 **控制台** `http://你的服务器IP:18990`，账号 `admin`，口令见方框。

进「模型接入」→ 添加：

| 字段 | 填什么 | 例子 |
|:---|:---|:---|
| **地址** | 服务商的 API 地址，**结尾必须带 `/v1`** | `https://api.deepseek.com/v1` |
| **Key** | 服务商给你的那串 | `sk-xxxxxxxxxxxx` |
| **模型** | 模型名，照服务商文档抄 | `deepseek-chat` |

点 **「测连通」** → 绿了 → 点 **「设为默认」**。

> [!IMPORTANT]
> 地址漏了 `/v1` 会 404，模型名写错会 401。这两处错了机器人不会报错，只是**不回话**。

### 3️⃣ 改人格（可选）

控制台 →「人格」→ 里面有一张默认卡，写着性格、说话方式、不能做的事。

**直接改文字保存就生效**，下一次说话就按新的来。想多备几个性格，新建一张再切过去。

---

## 🔌 打不开？先放行端口

**90% 的"打不开"都是这一个原因** —— 云服务器的安全组没放行端口。

装完脚本会提示：

```text
! 云服务器要去控制台的安全组里放行 18990 和 6081 端口
```

### 放行步骤（三家云厂商）

<details open>
<summary><b>🟠 阿里云 ECS</b></summary>

1. 登录 [阿里云控制台](https://ecs.console.aliyun.com)
2. 左侧 **云服务器 ECS** → **实例**
3. 找到你的服务器 → 点实例名进详情
4. 上方 **安全组** 标签 → 点安全组 ID
5. **配置规则** → **手动添加**
6. 填两条：

| 授权策略 | 优先级 | 协议类型 | 端口范围 | 授权对象 |
|:---|:---|:---|:---|:---|
| 允许 | 1 | 自定义 TCP | `18990/18990` | `0.0.0.0/0` |
| 允许 | 1 | 自定义 TCP | `6081/6081` | `0.0.0.0/0` |

7. 保存
</details>

<details>
<summary><b>🔵 腾讯云 CVM</b></summary>

1. 登录 [腾讯云控制台](https://console.cloud.tencent.com/cvm)
2. **云服务器** → **实例**
3. 找到服务器 → 右侧 **更多** → **安全组** → **配置规则**
4. **入站规则** → **添加规则**
5. 填两条：

| 类型 | 来源 | 协议端口 | 策略 |
|:---|:---|:---|:---|
| 自定义 | `0.0.0.0/0` | `TCP:18990` | 允许 |
| 自定义 | `0.0.0.0/0` | `TCP:6081` | 允许 |
</details>

<details>
<summary><b>🔴 华为云 ECS</b></summary>

1. 登录 [华为云控制台](https://console.huaweicloud.com/ecm)
2. **弹性云服务器 ECS** → **云服务器**
3. 找到服务器 → **更多** → **网络** → **更改安全组** → **管理安全组**
4. **入方向规则** → **添加规则**
5. 填两条：

| 协议 | 端口 | 源地址 |
|:---|:---|:---|
| TCP | `18990` | `0.0.0.0/0` |
| TCP | `6081` | `0.0.0.0/0` |
</details>

<details>
<summary><b>🟣 其他家 / 云防火墙</b></summary>

找到「**安全组**」「**防火墙**」「**网络 ACL**」这类入口，在**入站规则**里加两条 TCP 放行：`18990`、`6081`。

如果开了**云防火墙**，还要在防火墙策略里额外放行一次 —— 两处都要放。
</details>

---

## 🩺 还是打不开？按顺序查

| 现象 | 原因 | 怎么办 |
|:---|:---|:---|
| 🔄 一直转圈 / 拒绝连接 | 安全组没放行 | 上面那一节，放行 `18990` 和 `6081` |
| 🔐 提示要账号密码 | **正常**，这是登录页 | 账号 `admin`，口令见方框 |
| ⬜ 扫码页白屏 | QQ 客户端还在启动 | 等 1 分钟；还白就 `qqai logs snowluma` |
| 📭 控制台能开但数据全空 | 服务还没起完 | 等 30 秒刷新；还空就 `qqai doctor` |
| 🚫 模型报 401 / 404 | 地址或模型名不对 | 地址带 `/v1`，模型名照文档抄 |
| 🔇 机器人不说话 | 没扫码 / 没设默认模型 | 先确认扫码页里 QQ 在线，再看模型是否"已设为默认" |

**一条命令体检**：

```bash
qqai doctor
```

它会查：机器配置 → Docker → 容器状态 → 端口监听 → 控制台 → 日志 → QQ 版本，红的绿的列清楚。

---

## 🛠️ 常用命令

在 SSH 里直接敲，**不用记路径**：

```bash
qqai                  # 看地址、口令、各服务状态
qqai url              # 只看地址和口令
qqai logs             # 跟机器人日志（Ctrl+C 退出）
qqai logs snowluma    # 看 QQ 客户端日志
qqai restart          # 重启机器人
qqai pass             # 改控制台口令
qqai doctor           # 体检
qqai freeze           # 手动检查一次 QQ 版本
qqai help             # 全部命令
```

---

## 🔒 QQ 版本为什么锁死

这套 QQ 客户端依赖**具体版本**，QQ 一自动升级就掉线、就登不上。

所以包里带的是 `3.2.32-52194`，并且做了**三重防护**：

| 防护 | 做法 |
|:---|:---|
| 1️⃣ **断掉更新源** | `docker-compose.yml` 把 `qqpatch.gtimg.cn`、`downv6.qq.com` 指向 `127.0.0.1` |
| 2️⃣ **程序目录外挂** | QQ 由安装包提供并挂载进容器，不跟镜像更新 |
| 3️⃣ **定时还原** | `qq-freeze.timer` 每 30 分钟检查，发现版本被换自动还原并重启 |

检查记录在 `/var/log/qq-freeze.log`，想手动查：`qqai freeze`。

> [!WARNING]
> 别在容器里手动点"检查更新"。点了也没用，只会白等。

---

## 💾 数据在哪、怎么备份

```text
/opt/qqai
├── astrbot/data/      机器人数据：配置、人格、记忆、聊天记录   ← 备份这个
├── snowluma/data/     QQ 登录态、聊天缓存                     ← 也备份，但别外传
├── snowluma/qq/       固定版 QQ 程序（600M，不用备份）
├── panel/             网页控制台
├── qq-src/            原始 QQ 安装包（还原用）
├── .env               端口、扫码页密码
├── secrets.env        各服务口令
└── 安装结果.txt        地址和口令
```

**备份**只需打包前两个目录：

```bash
tar -czf ~/qqai-backup-$(date +%m%d).tar.gz -C /opt/qqai astrbot/data snowluma/data
```

> [!CAUTION]
> `snowluma/data` 里带着 **QQ 登录凭证**。别发群里、别传网盘。<br>
> 别人拿到这个目录，等于拿到你的 QQ 号。

**换服务器**：新机器装好，把这两个目录传过去覆盖，`qqai restart` 就活了 —— **连 QQ 都不用重新扫码**。

---

## ❓ 更多

| 想做的事 | 怎么做 |
|:---|:---|
| 改端口 | 编辑 `/opt/qqai/.env` 和 `/opt/qqai/panel/config.json`，然后 `qqai restart` |
| 只允许本机访问（走 SSH 隧道） | 重装时加 `--local-only` |
| 不装 QQ（自己已有协议端） | `sudo bash install.sh --no-qq` |
| 卸载但保留数据 | `sudo bash install.sh --uninstall` |
| 彻底删干净 | 上面那条 + `rm -rf /opt/qqai` + `docker rmi soulter/astrbot motricseven7/snowluma` |

---

## 📄 许可

自用随意。

包里的 **AstrBot**、**SnowLuma**、**QQ** 各自遵循原项目许可，**二次分发请保留出处**。

---

<div align="center">

**装的过程中卡住了？**
把 `qqai doctor` 的输出贴到 [Issues](../../issues)，写得越具体越好

</div>
