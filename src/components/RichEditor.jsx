import { useEffect, useRef, useState } from 'react';
import { EditorContent, useEditor, useEditorState } from '@tiptap/react';
import { shortcut } from '../i18n.js';
import { Node, mergeAttributes } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { Color, TextStyle, FontSize } from '@tiptap/extension-text-style';
import Highlight from '@tiptap/extension-highlight';
import TextAlign from '@tiptap/extension-text-align';
import Image from '@tiptap/extension-image';
import { Placeholder } from '@tiptap/extensions';
import {
  AlignCenter, AlignLeft, AlignRight, Bold, Highlighter, ImagePlus, Italic, Link2, List, ListOrdered, Minus, PilcrowLeft, PilcrowRight,
  Quote, Redo2, RemoveFormatting, Strikethrough, Underline, Undo2,
} from 'lucide-react';
import { sanitizeForEditor, sanitizeSignatureHtml } from '../emailHtml';
import { isRichLayoutSignature } from '../signatureBuilder';
import { classNames } from '../lib/format';

const COLORS = ['#1B1F22', '#5F6B73', '#B42318', '#B54708', '#017B66', '#175CD3', '#6941C6', '#C11574'];
const HIGHLIGHTS = ['#FEF0C7', '#D1FADF', '#D1E9FF', '#FCE7F6', '#EAECF0'];
const IMAGE_SIZES = [
  ['48', '48px'],
  ['80', '80px'],
  ['120', '120px'],
  ['180', '180px'],
  ['260', '260px'],
  ['', '100%'],
];
const MAX_IMAGE = 5 * 1024 * 1024;

const ResizableImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      width: {
        default: null,
        parseHTML: (el) => {
          const attr = el.getAttribute('width') || el.style?.width || '';
          const match = String(attr).match(/^(\d+)(?:px)?$/i);
          return match ? match[1] : null;
        },
        renderHTML: (attrs) => {
          if (!attrs.width) return {};
          const px = String(attrs.width).replace(/px$/i, '');
          if (!/^\d+$/.test(px)) return {};
          return { width: px, style: `width:${px}px;height:auto;` };
        },
      },
    };
  },
});

/** The signature lives in its own block so it can be swapped when the sender changes. */
const SignatureBlock = Node.create({
  name: 'signatureBlock',
  group: 'block',
  content: 'block+',
  defining: true,
  parseHTML: () => [{ tag: 'div[data-signature]:not([data-signature-html])' }],
  renderHTML: ({ HTMLAttributes }) => ['div', mergeAttributes(HTMLAttributes, { 'data-signature': 'true', class: 'signature-block' }), 0],
});

/** Rich HTML signature card (tables, inline CSS, sized logos) kept verbatim in composer & sent mail. */
const SignatureHtmlBlock = Node.create({
  name: 'signatureHtmlBlock',
  group: 'block',
  atom: true,
  selectable: true,
  defining: true,
  addAttributes() {
    return {
      html: {
        default: '',
        parseHTML: (el) => el.innerHTML || '',
      },
    };
  },
  parseHTML: () => [{ tag: 'div[data-signature-html]', priority: 60 }],
  renderHTML({ node }) {
    const dom = document.createElement('div');
    dom.setAttribute('data-signature', 'true');
    dom.setAttribute('data-signature-html', 'true');
    dom.className = 'signature-block signature-html-block';
    dom.innerHTML = sanitizeSignatureHtml(node.attrs.html);
    return dom;
  },
  renderText({ node }) {
    const tmp = document.createElement('div');
    tmp.innerHTML = sanitizeSignatureHtml(node.attrs.html);
    return (tmp.textContent || '').replace(/\s+/g, ' ').trim();
  },
  addNodeView() {
    return ({ node }) => {
      const dom = document.createElement('div');
      dom.setAttribute('data-signature', 'true');
      dom.setAttribute('data-signature-html', 'true');
      dom.className = 'signature-block signature-html-block';
      dom.contentEditable = 'false';
      dom.innerHTML = sanitizeSignatureHtml(node.attrs.html);
      return {
        dom,
        update(updatedNode) {
          if (updatedNode.type.name !== 'signatureHtmlBlock') return false;
          dom.innerHTML = sanitizeSignatureHtml(updatedNode.attrs.html);
          return true;
        },
      };
    };
  },
});

/** Quoted text of the message being answered. */
const QuoteBlock = Node.create({
  name: 'quoteBlock',
  group: 'block',
  content: 'block+',
  defining: true,
  parseHTML: () => [{ tag: 'div[data-quote]' }],
  renderHTML: ({ HTMLAttributes }) => ['div', mergeAttributes(HTMLAttributes, { 'data-quote': 'true', class: 'quote-block' }), 0],
});

export function setSignature(editor, html) {
  if (!editor) return;
  let signature = null;
  let quoteAt = null;
  editor.state.doc.forEach((node, offset) => {
    if (['signatureBlock', 'signatureHtmlBlock'].includes(node.type.name)) signature = { from: offset, to: offset + node.nodeSize };
    if (node.type.name === 'quoteBlock' && quoteAt === null) quoteAt = offset;
  });
  const clean = String(html || '').trim();
  const block = !clean
    ? null
    : (isRichLayoutSignature(clean)
      ? { type: 'signatureHtmlBlock', attrs: { html: sanitizeSignatureHtml(clean) } }
      : `<div data-signature="true">${sanitizeForEditor(clean)}</div>`);
  const chain = editor.chain();
  if (signature && block) chain.insertContentAt(signature, block, { updateSelection: false }).run();
  else if (signature) chain.deleteRange(signature).run();
  else if (block) chain.insertContentAt(quoteAt ?? editor.state.doc.content.size, block, { updateSelection: false }).run();
}

function readImage(file) {
  return new Promise((resolve, reject) => {
    if (file.size > MAX_IMAGE) return reject(new Error('Images must be smaller than 5 MB.'));
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

function insertImageFiles(editor, files, onError) {
  const images = [...files].filter((file) => /^image\/(png|jpe?g|gif|webp)$/i.test(file.type));
  if (!images.length) return false;
  Promise.all(images.map(readImage))
    .then((sources) => sources.forEach((src) => editor.chain().focus().setImage({ src }).run()))
    .catch((error) => onError?.(error.message));
  return true;
}

function ToolButton({ active, disabled, onClick, title, children, className }) {
  return (
    <button type="button" className={classNames('tool', active && 'is-active', className)} onMouseDown={(e) => e.preventDefault()} onClick={onClick} disabled={disabled} title={title} aria-label={title} aria-pressed={active || undefined}>
      {children}
    </button>
  );
}

function Swatches({ colors, onPick, onClear, clearLabel, customColor, customLabel }) {
  return (
    <div className="swatches" role="menu">
      {colors.map((color) => <button key={color} type="button" style={{ background: color }} onMouseDown={(e) => e.preventDefault()} onClick={() => onPick(color)} aria-label={color} />)}
      {customLabel && (
        <label className="swatch-custom">
          <input type="color" value={/^#[0-9a-f]{6}$/i.test(customColor || '') ? customColor : '#017B66'} onChange={(e) => onPick(e.target.value)} />
          <span>{customLabel}</span>
        </label>
      )}
      <button type="button" className="swatch-clear" onMouseDown={(e) => e.preventDefault()} onClick={onClear}>{clearLabel}</button>
    </div>
  );
}

function Toolbar({ editor, t, onPickImage, compact }) {
  const [menu, setMenu] = useState(null);
  const [link, setLink] = useState('');
  const state = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: e.isActive('bold'), italic: e.isActive('italic'), underline: e.isActive('underline'), strike: e.isActive('strike'),
      bullet: e.isActive('bulletList'), ordered: e.isActive('orderedList'), quote: e.isActive('blockquote'), link: e.isActive('link'),
      image: e.isActive('image'), imageWidth: e.getAttributes('image').width || '',
      heading: e.isActive('heading', { level: 2 }) ? 'h2' : e.isActive('heading', { level: 3 }) ? 'h3' : 'p',
      size: e.getAttributes('textStyle').fontSize || '',
      color: e.getAttributes('textStyle').color || '',
      left: e.isActive({ textAlign: 'left' }), center: e.isActive({ textAlign: 'center' }), right: e.isActive({ textAlign: 'right' }),
      canUndo: e.can().undo(), canRedo: e.can().redo(),
    }),
  });
  const run = (fn) => fn(editor.chain().focus()).run();
  const openLink = () => {
    setLink(editor.getAttributes('link').href || 'https://');
    setMenu(menu === 'link' ? null : 'link');
  };
  const applyLink = (event) => {
    event.preventDefault();
    const href = link.trim();
    if (!href || href === 'https://') run((c) => c.extendMarkRange('link').unsetLink());
    else if (/^(https?:|mailto:|tel:)/i.test(href)) run((c) => c.extendMarkRange('link').setLink({ href }));
    setMenu(null);
  };
  return (
    <div className="editor-toolbar" role="toolbar" aria-label={t('formatting')}>
      {!compact && <>
        <ToolButton className="tool-history" title={`${t('undo')} (${shortcut('Ctrl+Z')})`} disabled={!state.canUndo} onClick={() => run((c) => c.undo())}><Undo2 size={16} /></ToolButton>
        <ToolButton className="tool-history" title={`${t('redo')} (${shortcut('Ctrl+Y')})`} disabled={!state.canRedo} onClick={() => run((c) => c.redo())}><Redo2 size={16} /></ToolButton>
        <span className="tool-sep tool-history" />
        <select className="tool-select" value={state.heading} onChange={(e) => run((c) => (e.target.value === 'p' ? c.setParagraph() : c.setHeading({ level: e.target.value === 'h2' ? 2 : 3 })))} title={t('textStyle')}>
          <option value="p">{t('normalText')}</option>
          <option value="h2">{t('heading')}</option>
          <option value="h3">{t('subheading')}</option>
        </select>
        <select className="tool-select narrow" value={state.size} onChange={(e) => run((c) => (e.target.value ? c.setFontSize(e.target.value) : c.unsetFontSize()))} title={t('textSize')}>
          <option value="11px">11px</option>
          <option value="12px">{t('sizeSmall')}</option>
          <option value="">{t('sizeNormal')}</option>
          <option value="16px">16px</option>
          <option value="18px">{t('sizeLarge')}</option>
          <option value="24px">{t('sizeHuge')}</option>
        </select>
        <span className="tool-sep" />
      </>}
      <ToolButton title={t('bold')} active={state.bold} onClick={() => run((c) => c.toggleBold())}><Bold size={16} /></ToolButton>
      <ToolButton title={t('italic')} active={state.italic} onClick={() => run((c) => c.toggleItalic())}><Italic size={16} /></ToolButton>
      <ToolButton title={t('underline')} active={state.underline} onClick={() => run((c) => c.toggleUnderline())}><Underline size={16} /></ToolButton>
      <ToolButton title={t('strike')} active={state.strike} onClick={() => run((c) => c.toggleStrike())}><Strikethrough size={16} /></ToolButton>
      <span className="tool-menu">
        <ToolButton title={t('textColor')} onClick={() => setMenu(menu === 'color' ? null : 'color')}><span className="color-glyph" style={{ '--glyph': state.color || 'currentColor' }}>A</span></ToolButton>
        {menu === 'color' && <Swatches colors={COLORS} customColor={state.color} customLabel={t('customColor')} clearLabel={t('automatic')} onPick={(color) => { run((c) => c.setColor(color)); setMenu(null); }} onClear={() => { run((c) => c.unsetColor()); setMenu(null); }} />}
      </span>
      <span className="tool-menu">
        <ToolButton title={t('highlight')} onClick={() => setMenu(menu === 'mark' ? null : 'mark')}><Highlighter size={16} /></ToolButton>
        {menu === 'mark' && <Swatches colors={HIGHLIGHTS} clearLabel={t('none')} onPick={(color) => { run((c) => c.setHighlight({ color })); setMenu(null); }} onClear={() => { run((c) => c.unsetHighlight()); setMenu(null); }} />}
      </span>
      <span className="tool-sep" />
      <ToolButton title={t('bulletList')} active={state.bullet} onClick={() => run((c) => c.toggleBulletList())}><List size={16} /></ToolButton>
      <ToolButton title={t('numberedList')} active={state.ordered} onClick={() => run((c) => c.toggleOrderedList())}><ListOrdered size={16} /></ToolButton>
      {!compact && <ToolButton title={t('quote')} active={state.quote} onClick={() => run((c) => c.toggleBlockquote())}><Quote size={16} /></ToolButton>}
      <ToolButton title={t('insertDivider')} onClick={() => run((c) => c.setHorizontalRule())}><Minus size={16} /></ToolButton>
      <span className="tool-sep" />
      <span className="tool-menu">
        <ToolButton title={t('paragraph')} active={state.center || state.left || state.right} onClick={() => setMenu(menu === 'align' ? null : 'align')}>
          {state.center ? <AlignCenter size={16} /> : state.right ? <AlignRight size={16} /> : <AlignLeft size={16} />}
        </ToolButton>
        {menu === 'align' && (
          <div className="menu tool-list" role="menu">
            {[
              [t('alignLeft'), AlignLeft, (c) => c.setTextAlign('left')],
              [t('alignCenter'), AlignCenter, (c) => c.setTextAlign('center')],
              [t('alignRight'), AlignRight, (c) => c.setTextAlign('right')],
              [t('rightToLeft'), PilcrowLeft, (c) => c.setTextDirection('rtl')],
              [t('leftToRight'), PilcrowRight, (c) => c.setTextDirection('ltr')],
            ].map(([label, Icon, command]) => (
              <button key={label} type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => { run(command); setMenu(null); }}><Icon size={15} />{label}</button>
            ))}
          </div>
        )}
      </span>
      <span className="tool-sep" />
      <span className="tool-menu">
        <ToolButton title={t('insertLink')} active={state.link} onClick={openLink}><Link2 size={16} /></ToolButton>
        {menu === 'link' && (
          <form className="link-popover" onSubmit={applyLink}>
            <input autoFocus dir="ltr" value={link} onChange={(e) => setLink(e.target.value)} placeholder="https:// · mailto: · tel:" />
            <button className="button primary small">{t('apply')}</button>
            {state.link && <button type="button" className="button ghost small" onClick={() => { run((c) => c.extendMarkRange('link').unsetLink()); setMenu(null); }}>{t('removeLink')}</button>}
          </form>
        )}
      </span>
      <ToolButton title={t('insertImage')} onClick={onPickImage}><ImagePlus size={16} /></ToolButton>
      {state.image && (
        <select
          className="tool-select narrow"
          value={state.imageWidth}
          onChange={(e) => run((c) => c.updateAttributes('image', { width: e.target.value || null }))}
          title={t('imageWidth')}
          aria-label={t('imageWidth')}
        >
          {IMAGE_SIZES.map(([val, label]) => <option key={label} value={val}>{label}</option>)}
        </select>
      )}
      <ToolButton title={t('clearFormatting')} onClick={() => run((c) => c.unsetAllMarks().clearNodes())}><RemoveFormatting size={16} /></ToolButton>
    </div>
  );
}

export default function RichEditor({ content, onChange, onReady, placeholder, t, compact = false, autoFocus = false, onError, className }) {
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const editor = useEditor({
    textDirection: 'auto',
    autofocus: autoFocus ? 'start' : false,
    extensions: [
      StarterKit.configure({ link: { openOnClick: false, autolink: true, defaultProtocol: 'https', protocols: ['mailto', 'tel'] }, heading: { levels: [2, 3] } }),
      TextStyle,
      Color,
      FontSize,
      Highlight.configure({ multicolor: true }),
      TextAlign.configure({ types: ['heading', 'paragraph'] }),
      ResizableImage.configure({ allowBase64: true }),
      Placeholder.configure({ placeholder }),
      SignatureHtmlBlock,
      SignatureBlock,
      QuoteBlock,
    ],
    content,
    editorProps: {
      transformPastedHTML: (html) => sanitizeForEditor(html),
      handlePaste: (_view, event) => insertImageFiles(editorRef.current, event.clipboardData?.files || [], onError),
      handleDrop: (_view, event) => insertImageFiles(editorRef.current, event.dataTransfer?.files || [], onError),
      attributes: { class: 'rich-content', spellcheck: 'true' },
    },
    onUpdate: ({ editor: e }) => onChangeRef.current?.(e.getHTML(), e),
  });
  const editorRef = useRef(null);
  editorRef.current = editor;
  useEffect(() => {
    if (editor) onReady?.(editor);
  }, [editor]); // eslint-disable-line react-hooks/exhaustive-deps

  const pickImage = async () => {
    try {
      const src = await window.emargy.pickImage();
      if (src) editor.chain().focus().setImage({ src }).run();
    } catch (error) {
      onError?.(String(error.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
    }
  };

  if (!editor) return null;
  return (
    <div className={classNames('rich-editor', compact && 'compact', className)}>
      <Toolbar editor={editor} t={t} onPickImage={pickImage} compact={compact} />
      <EditorContent editor={editor} className="rich-body" />
    </div>
  );
}
