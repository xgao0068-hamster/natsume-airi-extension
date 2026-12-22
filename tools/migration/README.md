# 回迁工具

支持 v0.16.2。角色卡导入后会获得新标识，聊天需要重新关联。模块设置导入可能报错或遗漏记录，请补录记忆并核对结果。

## 1. 备份和导出

- **主人**同意正式切换后，正常退出两个应用，分别冷备份现有数据目录。保留旧目录。确认模块设置没有「含敏感信息」提示才保存。有提示则取消，由主人决定是否清空相应的网页搜索及 Discord 配置后重新导出。由主人补独立人设、重新填模型和语音凭据、批准需要的系统权限。
- **协调**可以操作隔离档案，逐张导出角色卡，在「设置 → 数据」分别导出聊天和模块设置。用仅本机可读写的目录存放导出与 ID 对照表，目录权限为 `0700`。不要将这些文件、名称或截图附到卡上。
- 角色卡详情的路由是 `#/settings/airi-card/<卡ID>`。可从本机该页的开发者工具读取 `location.hash`，在本机记录 ID。各张卡导入官方后对照新旧 ID，例如 `{"old-card":"new-card"}`。确认同名卡对应正确，所有会话和绑卡记忆都要包括在表内。

若带内置夏目预设的卡无法直接导出，先确认旧应用退出。工具读取指定的卡，在内存副本中去掉显示模型引用，再调用应用自己的分享包导出。原卡保留模型。用已有的私有目录放新 ZIP，随后在官方导入夏目正面 Live2D ZIP，并在卡的显示模型设置中重新指定。分享包只保留应用支持的字段。

```sh
python3 tools/migration/migrate.py export-card --app "$fork_app" \
  --profile "$fork_profile" --card-id "$old_card" --output "$work/card.zip"
```

## 2. 先在隔离的官方版导入角色卡和聊天

用单独的 `APP_USER_DATA_PATH` 及 16181 端口运行官方，不登录账号。选择要保留的角色卡，再导入已重绑的聊天副本。导入聊天会替换该档案的会话索引。正式目录只在主人确认冷备份和覆盖范围后操作。

```sh
python3 tools/migration/check_migration.py prepare chats \
  "$work/chats.json" "$work/chats-aligned.json" --map "$work/cards.json"
```

使用官方界面回导包后，重启并再导出角色卡和聊天。用 `cards --before … --after …` 对比卡名和人设，用 `chats "$work/chats-aligned.json" "$work/chats-after.json"` 检查每段会话的消息数、末条、图片字节及归属。额外空会话单独检查。没有内嵌字节的图片需要从原来源补。工具只验证未登录的本地档案，已登录档案由主人另在隔离环境核对。

## 3. 预览并补录记忆

先退出目标官方应用。以下命令会用指定档案后台启动官方，暂时仅启用搬家助手，完成后正常退出并恢复扩展配置。指定的档案目录须已存在，没有运行中的实例。两种命令只接受指定发行包的 v0.16.2。默认数据目录必须由主人确认，并在命令末尾另加 `--allow-default-profile`。此选项也适用于从旧应用默认档案导卡。演练用新目录。

```sh
python3 tools/migration/migrate.py memory --app "$official_app" \
  --profile "$official_profile" --modules "$work/modules.json" \
  --map "$work/cards.json" --confirmed-no-sensitive-warning
```

核对本地显示的 `source`、`bound`、`already_present` 和 `to_add`。确认后重新执行同一命令，加 `--apply --preview-count N`，把 `N` 换成预览中的 `to_add`。已有的相同内容与归属会计入匹配，原始导出中的重复条目按次数保留。实际待写条数与预览变化时，工具会停止并给出当前数量。任何中断后先重新预览，不直接沿用旧的条数。

重启官方，在「设置 → 数据 → 模块设置」检查无敏感提示后重新导出，核对原始导出与回验文件：

```sh
python3 tools/migration/check_migration.py memory "$work/modules.json" \
  "$work/modules-after.json" --map "$work/cards.json"
```

`contents_and_card_equal` 要等于拟搬的记忆数，`unknown_target_personas` 要为 0。通用记忆和每张卡的记忆都要抽查；新增记忆会有新 ID，目标若原来有内容，总条数可以更大。记忆开关按主人需要在官方应用里设置。如遇目标有不可读记录，保留原备份并先由协调在干净隔离档案复现。

配方及其他模块设置不通过本工具写入。确需配方时，由主人参考仅本机显示的清单重建，保持停用直到复查。不要将整份模块备份作为 v0.16.2 补录的替代步骤。

若工具提示临时状态保留，确认该档案的应用已经正常退出，再运行 `python3 tools/migration/migrate.py recover --profile "$official_profile"`。如使用默认档案，也须传 `--allow-default-profile`。扩展配置出现其他进程的改动时，先保留现状和备份，由协调核对。

## 白盒用例

```sh
python3 -m unittest discover -s tools/migration -p 'test_*.py'
node --test tools/migration/memory_plan.test.mjs
```
