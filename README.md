# Smart Indent · 智能缩进

v1.8.5 默认隐藏粘贴后的剪刀按钮，仍优先使用“重新计算缩进并粘贴”。需要 VS Code 1.100 或更新版本。编辑没有扩展名的文件或 `.txt` 时，可在右下角将语言模式切换为 C++。

## v1.8.5 粘贴模式按钮

在 VS Code 设置中搜索 `smartIndent.showPasteSelector`，勾选“是否弹出选择模式按钮”。下次粘贴时，如果有多种粘贴方式可选，就会显示剪刀按钮。取消勾选即可隐藏，无需重新加载窗口。隐藏按钮时仍可通过命令面板使用“粘贴为…”选择粘贴方式。

这个开关控制 VS Code 的原生粘贴按钮，适用于所有语言和粘贴提供程序。首次安装只提供隐藏按钮的默认值，保留已明确设置的 `editor.pasteAs.showPasteSelector`。切换开关会同步该项的用户级设置，工作区或特定语言的显式设置仍然优先。它不影响拖放按钮、粘贴优先级或 `editor.pasteAs.enabled`。

## v1.8.4 修复

- `public: int x;` 和 `case 1: return;` 这样的写法也会与所属代码块对齐。
- 无大括号的嵌套语句中，`return {};` 和 Lambda 内的大括号不会提前结束外层条件语句。`else` 和 `do … while` 末尾的 `while` 会回到相应层级。
- 用大括号包裹部分选区时，右大括号不会被末尾的 `//` 注释吞掉。
- 包含 `if`、`while` 等字样的中文标识符按完整名称识别。拖放预计算和换行计算可以独立读取不同位置的语法状态。

## 安装

[下载智能缩进 v1.8.5 安装包](./smart-indent-1.8.5.vsix)。在 GitHub 文件页面点击下载按钮即可保存。

在扩展视图右上角的“…”菜单中选择“从 VSIX 安装…”，选中 `smart-indent-1.8.5.vsix`，然后在命令面板执行“开发人员: 重新加载窗口”。v1.6.1 及后续版本可直接覆盖升级。若仍在使用 v1.6.0 或更早版本，请先禁用 `local-tools.relative-paste`，自定义设置和快捷键中的 `relativePaste.` 前缀也需改为 `smartIndent.`。

## C++ 访问说明符

在 C++、CUDA C++ 或 Objective-C++ 中，将光标放在 `protected` 后面并输入半角冒号。下例中的 `│` 表示光标。

```cpp
struct Outer {
    class Inner {
        protected│
    };
};
```

输入后，`protected:` 与 `class Inner` 对齐。按 Enter 后，下一行按成员的层级缩进。

```cpp
struct Outer {
    class Inner {
    protected:│
    };
};
```

`public:` 和 `private:` 遵循相同规则。该功能默认开启，支持单光标输入，按编辑器设置用空格或 Tab 对齐。它只调整行首空白，保留行尾注释，跳过成员函数体、注释和字符串。无需开启 `editor.formatOnType`。

## 鼠标拖放

选中一段代码，用鼠标将它拖到另一个位置。直接拖动会移动选区，按住 Ctrl 拖动会复制选区（macOS 使用 Option）。例如把 `if (ok)` 和它下面的语句拖进 `void f()` 的函数体后，结果如下。

```cpp
void f() {
    if (ok)
        run();
}
```

- 在同一编辑器内拖动单个选区时，插件根据 VS Code 完成的移动或复制以及落点选区识别拖放。拖回原选区由编辑器处理。请保持 `editor.dragAndDrop` 开启。
- 选区稳定后，插件分批计算行首、首个非空白字符前和行尾的缩进。向下移动时会预先考虑从原位置移除选区后的代码结构。遇到快速拖动、未预先计算的落点或缩进设置变化时，会按实际落点计算。
- [VS Code 内部拖动](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/contrib/dnd/browser/dnd.ts#L187-L193)先写入原文，插件收到通知后只修改有差异的行首空格和 Tab，仍可能短暂显示原缩进。若缩进发生变化，第一次撤销会恢复原缩进，第二次撤销会还原拖放。若缩进已正确，插件不会额外编辑。
- 从其他应用拖入纯文本时使用 VS Code 的 `editor.dropIntoEditor.enabled` 功能。文件和链接资源由原有的处理程序接收。多光标和跨编辑器移动不由插件模拟。

## 换行与大括号包裹

在 C、C++、CUDA C++、Objective-C 和 Objective-C++ 中，将光标放在 `for (...)` 后按 Enter。即使省略大括号，循环体也会多缩进一级。输入 `work(i);` 后再按 Enter，光标会回到 `for` 所在层级。`│` 表示光标。

```cpp
void run() {
    for (int i = 0; i < n; ++i)
        work(i);
    │
}
```

`if`、`else`、`while` 和嵌套的单条语句也会按结构缩进。在 `{│}` 之间换行时，光标进入块内，右大括号另起一行。

在 `work(i);` 下方写一行 `log(i);`，选中这两行并按 `{`（常见中英文键盘为 `Shift + [`），插件会将两行都放进循环体。包裹和缩进可以一次撤销。

```cpp
void run() {
    for (int i = 0; i < n; ++i)
    {
        work(i);
        log(i);
    }
    done();
}
```

选中完整代码行时，大括号各占一行。选区终点落在 `done();` 的行首或前导缩进里时，该行原样保留在括号外。只选中部分表达式时，大括号紧贴选区。单行选区和多光标沿用 VS Code 的编辑行为。其他键盘布局可在快捷键设置中为“智能缩进：用大括号包裹选区”绑定对应按键。

## 整行复制与粘贴

开启 `editor.emptySelectionClipboard` 后，不选中文字直接按 Ctrl+C，再把单个光标放到目标行任意位置按 Ctrl+V。即使光标左边已有代码，复制的行也会插入目标行上方，并按新行所在层级重新计算缩进。目标行的缩进和正文保持原样，光标随目标行下移，仍停在原来的列。

例如整行复制顶格的 `work();`，在 `next();` 中间粘贴，结果如下。符号 `│` 表示光标。

```cpp
void run() {
    if (ready) {
        work();
        ne│xt();
    }
}
```

开启剪刀按钮后，在粘贴菜单中切换到“插入纯文本”，`work();` 会保留复制时的缩进，仍单独占一行，`next();` 和光标列保持原样。VS Code 切换模式时会先撤销智能粘贴，再按原光标位置插入纯文本。插件识别到这两步后修正位置，因此切换后可能需要撤销两次。直接使用智能粘贴仍可一次撤销。

手动选中文本复制（即使包含末尾换行）、粘贴时有选区或关闭整行复制设置时，使用普通粘贴规则。若剪贴板工具清除了复制来源标记，插件会按普通文本处理。

## 示例

在 `void start() {` 下一行的空行上粘贴以下代码。即使光标在第 1 列，或者空行上已有多余的空格，也无需手动调整光标。

```cpp
if (ready) {
run();
                }
```

如果编辑器每级缩进 4 个空格，首行会自动缩进 4 个空格，代码块内部缩进 8 个空格，右花括号与首行对齐。

```cpp
void start() {
    if (ready) {
        run();
    }
}
```

## C/C++ 粘贴规则

1. **确定起点**。忽略每行原有的前导空格和 Tab，包括首行和空行。插入点左侧只有空白时，根据上文定位首行并替换左侧缩进。左侧已有文字时，保留原来的插入位置，首行从该位置开始，不带入复制时的缩进。
2. **逐行计算**。从文件开头读取到光标，接着逐行处理粘贴内容。圆括号内的跨行参数对齐到左括号之后。代码块、无花括号的控制语句和嵌套的 `else` 会按语法层级排版。`case`、`default` 和访问说明符与所在块的起始行对齐。
3. **接回原文**。光标右侧或选区末端之后的所有字符直接跟在粘贴末尾，包括空格和 Tab。光标停在粘贴内容与原文之间。

例如，假设每级缩进 4 个空格，`│` 代表光标，`·` 代表一个空格。在下方位置粘贴两行 `a` 和 `b`。

```text
if (ready) {
··│··next();
}
```

粘贴后，首行和末行各缩进 4 个空格，光标右侧原有的两个空格保留。

```text
if (ready) {
····a
····b│··next();
}
```

## 空格与制表符

点击 VS Code 状态栏中的“空格”或“制表符”即可选择当前文件的缩进方式。插件读取当前编辑器的实际设置，支持自动检测。

- 空格模式使用 `editor.indentSize` 作为一级缩进。使用默认的 `tabSize` 时，一级等于 `editor.tabSize` 列。
- Tab 模式以一个制表位为一级。对齐函数参数等非整数级位置时，先生成完整的 Tab，再用空格补齐剩余列。例如制表位宽度为 4 时，9 列缩进会生成两个 Tab 和一个空格。
- 两种模式都按照下一个制表位计算已有 Tab 的宽度，保留字符串内容和行内空白。v1.6.0 修复了粘贴 C++ 多行原始字符串时首行末尾的空格和 Tab 被删除的问题。

## 适用范围

- C、C++、CUDA C++、Objective-C 和 Objective-C++ 使用新引擎。其他语言继续使用通用规则。
- C/C++ 预处理指令通常顶格，粘贴和拖放的宏续行统一缩进一级。原始字符串和跨行字符串字面量中的空白属于字符串内容，按原样保留。引擎不展开宏，也不计算条件编译分支，复杂宏和不完整的代码仍可能需要手动调整。
- 根据目标编辑器的缩进宽度、Tab 宽度和空格设置生成缩进。从第二行起，空行和只有空格或 Tab 的行也按所在层级缩进。连续空行不会改变层级。
- 普通粘贴内容以换行结束时，最后一行也会补齐缩进，光标停在缩进之后。整行复制附带的换行只用于分隔新行和目标行。若启用了保存时删除行尾空格，保存文件时编辑器可能会清除空行上的缩进。
- 插件通过括号、常见控制语句、Python 冒号和 HTML/XML 标签等线索判断层级。它不会运行代码格式化工具或改写行内内容。
- Python、YAML 等语言的部分层级只能通过原始缩进判断。移除缩进后可能无法推断块的结束位置。多行字符串中的行首空白也会重新计算。需要保留空白时，请使用“粘贴为文本”。
- 多光标粘贴沿用 VS Code 的处理方式。

## 设置

在设置中搜索 `smartIndent`。

| 设置 | 默认值 | 作用 |
| --- | --- | --- |
| `smartIndent.enabled` | `true` | 智能缩进总开关 |
| `smartIndent.showPasteSelector` | `false` | 是否弹出选择模式按钮（粘贴后的剪刀图标） |
| `smartIndent.indentOnDrop` | `true` | 拖动选区和拖入纯文本时重新计算缩进 |
| `smartIndent.indentOnEnter` | `true` | 按 Enter 时计算下一行缩进 |
| `smartIndent.indentAccessLabels` | `true` | 输入冒号时，将 `public:`、`protected:` 和 `private:` 与最内层 `struct` 或 `class` 声明对齐 |
| `smartIndent.wrapSelection` | `true` | 选中多行并按 `{` 时包裹并调整缩进 |
| `smartIndent.alignToCursor` | `true` | 仅用于通用规则。开启时按插入列对齐，关闭时按行首缩进对齐。C/C++ 使用语法上下文 |

安装或启动时，插件会将 `text.relativeIndent`（重新计算缩进并粘贴）放在 `editor.pasteAs.preferences` 首位。新配置使用扩展提供的默认值。若用户设置中已写入该列表，启用插件时会更新列表并保留其他选项的相对顺序。插件不会修改项目的工作区设置，工作区显式指定的首选项仍然优先。

若粘贴没有触发，请确认 VS Code 的 `editor.pasteAs.enabled` 已开启。粘贴后切换到“插入纯文本”只影响这次粘贴。

## 实现参考

v1.7.0 参考了小熊猫 C++ 的 [QSynEdit::dropEvent](https://github.com/royqh1979/RedPanda-CPP/blob/v3.5/libs/qsynedit/qsynedit/qsynedit.cpp#L6676-L6773) 和 VS Code 的 [DragAndDropCommand](https://github.com/microsoft/vscode/blob/main/src/vs/editor/contrib/dnd/browser/dragAndDropCommand.ts)。拖放和粘贴共用一套插入逻辑。

v1.6.0 参考了小熊猫 C++ 的 [QSynEdit 换行逻辑](https://github.com/royqh1979/RedPanda-CPP/blob/v3.5/libs/qsynedit/qsynedit/qsynedit.cpp#L2385-L2455) 和 [Editor::handleBraceCompletion 选区处理](https://github.com/royqh1979/RedPanda-CPP/blob/v3.5/RedPandaIDE/src/editor.cpp#L2666-L2745)。

C/C++ 引擎参考了 [Red Panda C++ v3.5](https://github.com/royqh1979/RedPanda-CPP/tree/v3.5) 的 [QSynEdit 粘贴流程](https://github.com/royqh1979/RedPanda-CPP/blob/v3.5/libs/qsynedit/qsynedit/qsynedit.cpp#L5755-L5851)、[CppFormatter 缩进计算](https://github.com/royqh1979/RedPanda-CPP/blob/v3.5/libs/qsynedit/qsynedit/formatter/cppformatter.cpp#L24-L193) 和 [CppSyntaxer 语法状态](https://github.com/royqh1979/RedPanda-CPP/blob/v3.5/libs/qsynedit/qsynedit/syntaxer/cpp.cpp)。本插件使用 JavaScript 独立实现，保留 VS Code 原生整行粘贴和选区右侧原文。

## 开发

用 VS Code 打开项目后按 F5 即可调试。Windows 下执行 `pwsh -File ./package.ps1` 可重新生成 VSIX，无需安装 npm 依赖。

运行以下命令测试缩进规则、粘贴模式切换和拖放。也可单独运行 `node --test test/matrix.test.js`，检查不同缩进和换行符组合下的重复粘贴结果，并对照拖放预计算和重新计算的结果。

```sh
node --test test/indent.test.js test/cpp.test.js test/editing.test.js test/drag.test.js test/linePaste.test.js test/matrix.test.js
```
