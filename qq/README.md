# QQ 客户端包放这里

这个目录默认是空的。镜像里的协议端需要一个固定版本的 QQ 客户端：

```
QQ-3.2.32-52194-linux-x64.tar.gz   (约 254 MB)
```

## 为什么不在仓库里

GitHub 单文件上限 100 MB，这个包 254 MB，进不了 git 历史。
所以它放在 **Releases** 里，仓库只留脚本。

## 两种用法

**A. 从 Release 下（推荐）**

1. 打开本仓库的 Releases 页
2. 下载 `QQ-3.2.32-52194-linux-x64.tar.gz`
3. 丢进这个 `qq/` 目录，再 `bash install.sh`

**B. 直接给直链**

```bash
QQ_PACKAGE_URL=https://你的地址/QQ-3.2.32-52194-linux-x64.tar.gz bash install.sh
```

脚本会自己下载到 `qq/` 再解压。

## 不想装固定版 QQ

```bash
bash install.sh --no-qq
```

机器人本体照常启动，QQ 协议端你自己另配（NapCat / Lagrange 都行）。
但要注意：**版本不对，扫码登录可能秒掉**，固定版就是为了躲这个。
