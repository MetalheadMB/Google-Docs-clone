import { useEditorState, type Editor } from "@tiptap/react";

export function Toolbar({ editor }: { editor: Editor | null }) {
  const s = useEditorState({
    editor,
    selector: ({ editor }) =>
      editor
        ? {
            block: editor.isActive("heading", { level: 1 })
              ? "h1"
              : editor.isActive("heading", { level: 2 })
                ? "h2"
                : editor.isActive("heading", { level: 3 })
                  ? "h3"
                  : "p",
            bold: editor.isActive("bold"),
            italic: editor.isActive("italic"),
            underline: editor.isActive("underline"),
            strike: editor.isActive("strike"),
            bullet: editor.isActive("bulletList"),
            ordered: editor.isActive("orderedList"),
            quote: editor.isActive("blockquote"),
            canUndo: editor.can().undo(),
            canRedo: editor.can().redo(),
          }
        : null,
  });
  if (!editor || !s) return null;

  const chain = () => editor.chain().focus();
  const setBlock = (v: string) => {
    if (v === "p") chain().setParagraph().run();
    else chain().setHeading({ level: Number(v[1]) as 1 | 2 | 3 }).run();
  };

  const Btn = (p: { on?: boolean; label: string; keys?: string; onClick: () => void; disabled?: boolean; children: React.ReactNode }) => (
    <button
      type="button"
      className={`tool${p.on ? " on" : ""}`}
      aria-pressed={p.on}
      aria-label={p.label}
      title={p.keys ? `${p.label} (${p.keys})` : p.label}
      onMouseDown={(e) => e.preventDefault()} // keep the editor selection
      onClick={p.onClick}
      disabled={p.disabled}
    >
      {p.children}
    </button>
  );

  return (
    <div className="toolbar" role="toolbar" aria-label="Formatting">
      <Btn label="Undo" keys="Ctrl+Z" onClick={() => chain().undo().run()} disabled={!s.canUndo}>↶</Btn>
      <Btn label="Redo" keys="Ctrl+Shift+Z" onClick={() => chain().redo().run()} disabled={!s.canRedo}>↷</Btn>
      <span className="sep" />
      <select className="block-select" value={s.block} onChange={(e) => setBlock(e.target.value)} aria-label="Text style">
        <option value="p">Normal text</option>
        <option value="h1">Heading 1</option>
        <option value="h2">Heading 2</option>
        <option value="h3">Heading 3</option>
      </select>
      <span className="sep" />
      <Btn label="Bold" keys="Ctrl+B" on={s.bold} onClick={() => chain().toggleBold().run()}><b>B</b></Btn>
      <Btn label="Italic" keys="Ctrl+I" on={s.italic} onClick={() => chain().toggleItalic().run()}><i>I</i></Btn>
      <Btn label="Underline" keys="Ctrl+U" on={s.underline} onClick={() => chain().toggleUnderline().run()}><u>U</u></Btn>
      <Btn label="Strikethrough" on={s.strike} onClick={() => chain().toggleStrike().run()}><s>S</s></Btn>
      <span className="sep" />
      <Btn label="Bulleted list" on={s.bullet} onClick={() => chain().toggleBulletList().run()}>• ≡</Btn>
      <Btn label="Numbered list" on={s.ordered} onClick={() => chain().toggleOrderedList().run()}>1. ≡</Btn>
      <Btn label="Quote" on={s.quote} onClick={() => chain().toggleBlockquote().run()}>❝</Btn>
      <span className="sep" />
      <Btn label="Clear formatting" onClick={() => chain().unsetAllMarks().clearNodes().run()}>T̸</Btn>
    </div>
  );
}
