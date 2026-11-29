# 传到 GitHub

这个目录已经是干净的可提交状态：没有密钥、没有登录态、没有运行数据。
下面三步传上去。

## 一、先看仓库体积

```bash
du -sh .
```

大概 72 MB，其中 71 MB 是面板前端的 3D 小屋资源（模型、贴图）。
单文件最大 6 MB，远低于 GitHub 的 100 MB 限制，可以直接普通提交，
不需要 LFS。

## 二、建仓库并推

在 GitHub 上新建一个空仓库（不要勾 README / .gitignore），然后：

```bash
cd qqai-whale-2.0
git init
git add .
git commit -m "QQAI 鲸鱼机器人 2.0：一键部署包"
git branch -M main
git remote add origin https://github.com/你的用户名/qqai-whale-2.0.git
git push -u origin main
```

第一次推 72 MB，看网速，国内可能需要挂代理或用 SSH 方式。

## 三、把 QQ 包传到 Release

1. 仓库页右侧 **Releases** → **Create a new release**
2. Tag 填 `v2.0`，标题随便写
3. 附件上传 `QQ-3.2.32-52194-linux-x64.tar.gz`
4. 发布

发完之后，README 里那句「从 Release 下载」就能点进去了。

## 别人怎么装

```bash
git clone https://github.com/你的用户名/qqai-whale-2.0.git
cd qqai-whale-2.0
# 把 QQ 包放进 qq/ （从 Release 下）
sudo bash install.sh --admin-qq 你的QQ号
```

## 注意

- `install.sh` 会自己装 Docker、拉镜像、生成随机口令，不用手动配
- 面板口令装完会打印在终端最后，也会写进 `/opt/qqai/panel/config.json`
- 卸载：`sudo bash install.sh --uninstall`（数据保留）
