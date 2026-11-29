# QQAI 鲸鱼机器人 · 一键安装包

一个住在你自己服务器上的 QQ 机器人。它有自己的 QQ 号、自己的性格，会看群聊、会接话、会记事。

整个包已经打好了：**机器人框架 + QQ 客户端 + 网页控制台 + 指定版本 QQ**。你不用懂 Docker，也不用装 Python 环境，一条命令装完。

---

## 一、先看这个（30 秒）

| 你需要 | 说明 |
|---|---|
| 一台服务器 | Ubuntu 22.04 / 24.04 或 Debian 12，**x86_64**，2 核 4G 起，硬盘 15G |
| 一个 QQ 号 | 专门给机器人用的，最好是小号，手机能扫码 |
| 一个模型 API | 任意 OpenAI 兼容接口（DeepSeek、通义、Kimi、中转站都行），有地址和 Key |

> 阿里云 / 腾讯云 / 华为云的学生机、轻量服务器都能装。
> **ARM 机器（部分甲骨文免费机）装不了**，QQ 客户端只有 x86_64 版本。

---

## 二、安装

两条路，挑一条。

### 方式 A：从 GitHub 拉（仓库里就是这份代码）

```bash
git clone https://github.com/你的用户名/qqai-whale-2.0.git
cd qqai-whale-2.0
# QQ 客户端包在 Releases 里，下下来放进 qq/ （250MB，进不了 git）
sudo bash install.sh --admin-qq 你的QQ号
```

`--admin-qq` 会同时写进人格卡当她的主人；不填也行，装完在面板里设。

### 方式 B：用离线整包（QQ 包已经塞好了）

**第 1 步**：把 `qqai-whale-2.0-final.tar.gz` 传到服务器。

不会传？用任意一种：

- **宝塔面板** → 文件 → 上传到 `/root`
- **FinalShell / Xshell** → 直接把文件拖进窗口
- **Windows 命令行**（在下载目录按住 Shift 右键"在此处打开 PowerShell"）：
  ```powershell
  scp .\qqai-whale-2.0-final.tar.gz root@你的服务器IP:/root/
  ```

**第 2 步**：SSH 登录服务器（宝塔的"终端"也行），粘贴：

```bash
cd /root && tar -xzf qqai-whale-2.0-final.tar.gz && cd qqai-whale-2.0 && bash install.sh
```

**就这一条。** 剩下的全自动，5~10 分钟，中间不用管。

安装过程会依次做这些事，你只会看到一行行打勾：

```
[1/12]  检查这台机器合不合格
[2/12]  安装基础工具
[3/12]  安装 Docker
[4/12]  生成配置和口令
[5/12]  下载容器镜像（最慢的一步）
[6/12]  初始化机器人数据目录
[7/12]  装插件、默认配置、人格卡
[8/12]  安装固定版 QQ
[9/12]  启动服务
[10/12] 安装网页控制台
[11/12] 开放端口、装守护
[12/12] 收尾自检
```

**装完屏幕上会出现一个方框**，里面是控制台地址、账号、口令，还有扫码页地址。**截图存下来**，同时也写进了 `/opt/qqai/安装结果.txt`，忘了就敲 `qqai` 再看。

想自己指定端口或管理员 QQ：

```bash
bash install.sh --port 18990 --vnc-port 6081 --admin-qq 123456789
```

---

## 三、装完做三件事

### 1. 登录 QQ

浏览器打开扫码页：`http://你的服务器IP:6081/vnc.html`，密码在装完的方框里（也写在 `/opt/qqai/.env` 的 `VNC_PASSWORD`）。

里面是一台虚拟桌面，QQ 已经开着，用手机 QQ 扫码登录。**手机上也能打开这个页面**，扫码更方便。

登录后别关窗口，让它挂着。

### 2. 填模型 API

浏览器打开控制台：`http://你的服务器IP:18990`，账号 `admin`，口令在方框里。

进「模型接入」→ 添加：

| 字段 | 填什么 |
|---|---|
| 地址 | `https://api.deepseek.com/v1` 这种，**结尾要带 `/v1`** |
| Key | 服务商给你的那串 |
| 模型 | 例如 `deepseek-chat` |

点「测连通」，绿了再点「设为默认」。

### 3. 改人格

控制台 →「人格」，里面已经有一张叫「温顺」的卡，写着她的性格、说话方式、不能做的事。

**直接改文字保存就行**，她下一次说话就按新的来。想加几张不同性格的，新建一个再切过去。

---

## 四、打不开？按这个顺序查

| 现象 | 原因 | 怎么办 |
|---|---|---|
| 浏览器一直转圈 / 拒绝连接 | 云服务器安全组没放行 | 去云厂商控制台，安全组放行 `18990` 和 `6081` 端口 |
| 提示要账号密码 | 这是正常的 | 账号 `admin`，口令见装完的方框 |
| 扫码页白屏 | QQ 客户端还在启动 | 等 1 分钟；还白就 `qqai logs snowluma` |
| 控制台能开但数据全空 | 机器人还没起完 | 等 30 秒刷新；还空就 `qqai doctor` |
| 模型报 401 / 404 | 地址或模型名不对 | 地址带 `/v1`，模型名照服务商文档抄 |

一条命令体检：

```bash
qqai doctor
```

它会把机器、Docker、容器、端口、控制台、日志、QQ 版本全查一遍，红的绿的列得清清楚楚。**修不好就把它的输出发出来。**

---

## 五、常用命令

在 SSH 里敲，不用记路径：

```bash
qqai              # 看地址、口令、各服务状态
qqai url          # 只看地址和口令
qqai logs         # 跟机器人日志（Ctrl+C 退出）
qqai logs snowluma  # 看 QQ 客户端日志
qqai restart      # 重启机器人
qqai pass         # 改控制台口令
qqai doctor       # 体检
qqai freeze       # 手动检查一次 QQ 版本
qqai help         # 全部命令
```

---

## 六、QQ 版本为什么锁死

这套 QQ 客户端（SnowLuma）依赖 QQ 的**具体版本**，QQ 一自动升级就掉线、就登不上。所以包里带的是 `3.2.32-52194`，并且做了三重防护：

1. `docker-compose.yml` 把 QQ 的热更新域名 `qqpatch.gtimg.cn`、`downv6.qq.com` 指向 `127.0.0.1` —— 它在容器里根本下不到新版本；
2. QQ 程序目录由安装包提供并挂载进容器，不跟着镜像走；
3. 系统里有个 `qq-freeze.timer`，每 30 分钟检查一次，发现版本被换会自动从原始安装包还原并重启。

检查记录在 `/var/log/qq-freeze.log`。想手动查一次：`qqai freeze`。

> 别在容器里手动点"检查更新"。点了也没用，但会白等。

---

## 七、数据在哪、怎么备份

```
/opt/qqai
├── astrbot/data/      机器人数据：配置、人格、记忆、聊天记录  ← 备份这个
├── snowluma/data/     QQ 登录态、聊天缓存                    ← 也备份，但别外传
├── snowluma/qq/       固定版 QQ 程序（600M，不用备份）
├── panel/             网页控制台
├── qq-src/            原始 QQ 安装包（还原用）
├── .env               端口、扫码页密码
├── secrets.env        各服务口令
└── 安装结果.txt        地址和口令
```

**备份**只打包前两个目录：

```bash
tar -czf ~/qqai-backup-$(date +%m%d).tar.gz -C /opt/qqai astrbot/data snowluma/data
```

`snowluma/data` 里带着 QQ 登录凭证，**别发群里、别传网盘**。

换服务器：装好新的，把这两个目录传过去覆盖，`qqai restart` 就活了，连 QQ 都不用重新扫码。

---

## 八、更多

| 想做的事 | 命令 |
|---|---|
| 改端口 | 编辑 `/opt/qqai/.env` 和 `/opt/qqai/panel/config.json`，然后 `qqai restart` |
| 只允许本机访问（走 SSH 隧道） | 重装时加 `--local-only` |
| 不装 QQ（自己已有） | `bash install.sh --no-qq` |
| 卸载但留数据 | `bash install.sh --uninstall` |
| 彻底删干净 | 上面那条 + `rm -rf /opt/qqai` + `docker rmi soulter/astrbot motricseven7/snowluma` |

**许可**：自用随意。里面的 AstrBot、SnowLuma、QQ 各自遵循原项目许可，二次分发请保留出处。
