function stripInlineMarkdown(text) {
  return String(text || "")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/__(.+?)__/g, "$1")
    .replace(/`([^`]+)`/g, "「$1」")
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1")
    .trim();
}

/** 将 Markdown 文本转换为适合原生 WXML 渲染的轻量块列表 */
function parseMarkdownBlocks(rawText) {
  const lines = String(rawText || "").replace(/\r\n/g, "\n").split("\n");
  const blocks = [];
  let inCode = false;
  let codeLines = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();

    if (trimmed.startsWith("```")) {
      if (inCode) {
        blocks.push({ type: "code", text: codeLines.join("\n") });
        codeLines = [];
        inCode = false;
      } else {
        inCode = true;
      }
      continue;
    }
    if (inCode) {
      codeLines.push(line);
      continue;
    }
    if (!trimmed) continue;

    const heading = /^(#{1,3})\s+(.+)$/.exec(trimmed);
    if (heading) {
      blocks.push({
        type: heading[1].length === 1 ? "h1" : heading[1].length === 2 ? "h2" : "h3",
        text: stripInlineMarkdown(heading[2]),
      });
      continue;
    }

    const task = /^[-*+]\s+\[([ xX])\]\s+(.+)$/.exec(trimmed);
    if (task) {
      blocks.push({
        type: "task",
        done: task[1].toLowerCase() === "x",
        text: stripInlineMarkdown(task[2]),
      });
      continue;
    }

    const bullet = /^[-*+]\s+(.+)$/.exec(trimmed);
    if (bullet) {
      blocks.push({ type: "bullet", text: stripInlineMarkdown(bullet[1]) });
      continue;
    }

    const ordered = /^(\d+)[.)]\s+(.+)$/.exec(trimmed);
    if (ordered) {
      blocks.push({ type: "ordered", index: ordered[1], text: stripInlineMarkdown(ordered[2]) });
      continue;
    }

    const quote = /^>\s*(.+)$/.exec(trimmed);
    if (quote) {
      blocks.push({ type: "quote", text: stripInlineMarkdown(quote[1]) });
      continue;
    }

    blocks.push({ type: "p", text: stripInlineMarkdown(trimmed) });
  }

  if (inCode && codeLines.length) {
    blocks.push({ type: "code", text: codeLines.join("\n") });
  }
  return blocks;
}

module.exports = {
  stripInlineMarkdown,
  parseMarkdownBlocks,
};
