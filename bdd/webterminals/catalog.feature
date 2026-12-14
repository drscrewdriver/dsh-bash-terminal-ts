# @bdd-source: src/webterminals/catalog.ts
# @bdd-anchor: CATALOG_TTL_MS
# @bdd-anchor: fsProbe
# @bdd-anchor: listWslDistros
# @bdd-anchor: CatalogSource
# @bdd-anchor: CatalogProvider
# @bdd-anchor: createCatalogProvider
# @bdd-hash: 1e7f745321fe

Feature: webterminals/catalog
  作为本仓维护者
  我需要 src/webterminals/catalog.ts 的对外行为被规格化描述
  以便版本切片发布时复核该文件的外部契约是否被无意破坏

  Scenario: 【现状】webterminals/catalog 的导出面与锚点一致
    Given 源码文件 "src/webterminals/catalog.ts" 存在于当前工作树
    And 其导出面包含 `CATALOG_TTL_MS`、`fsProbe`、`listWslDistros`、`CatalogSource`、`CatalogProvider`、`createCatalogProvider`
    When 运行本仓门禁测试（含 bdd-anchors 核对）
    Then 镜像 bdd/webterminals/catalog.feature 的锚点与源码导出一一对应

  Scenario: 【现状】webterminals/catalog 的外部契约未被无意破坏
    Given 镜像指纹对应源码内容（STAR_VERSION 字面量归一化后计算）
    When 该文件所属版本切片发布
    Then 镜像随同一 commit 进入发布物，且 bdd-anchors 门禁保持全绿
