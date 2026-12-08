function cleanCss(css, source) {
  const text = css.replace(/\r\n?/g, "\n");
  let result = "";

  for (let index = 0; index < text.length;) {
    const character = text[index];
    if (character === '"' || character === "'") {
      const end = stringEnd(text, index, source);
      result += text.slice(index, end);
      index = end;
    } else if (text.startsWith("/*", index)) {
      const end = text.indexOf("*/", index + 2);
      if (end === -1) throw new Error(`${source}: unterminated comment`);
      result += " ";
      index = end + 2;
    } else {
      result += character;
      index += 1;
    }
  }
  return result;
}

function stringEnd(text, start, source) {
  const quote = text[start];
  for (let index = start + 1; index < text.length; index += 1) {
    if (text[index] === "\n") {
      throw new Error(`${source}: newline in string`);
    }
    if (text[index] === "\\") {
      index += 1;
      if (index >= text.length || text[index] === "\n") {
        throw new Error(`${source}: unsupported string escape`);
      }
    } else if (text[index] === quote) {
      return index + 1;
    }
  }
  throw new Error(`${source}: unterminated string`);
}

export function parseImports(css, source = "index.css") {
  const text = cleanCss(css, source);
  const imports = [];
  let index = 0;
  while (index < text.length) {
    const whitespace = /^\s*/.exec(text.slice(index))[0];
    index += whitespace.length;
    if (index === text.length) break;
    const match = /^@import\s+(?:"([^"\\\n]*)"|'([^'\\\n]*)')\s*;/.exec(
      text.slice(index)
    );
    if (!match) {
      throw new Error(`${source}: unsupported or malformed import or entry content`);
    }
    imports.push(match[1] ?? match[2]);
    index += match[0].length;
  }
  return imports;
}

export function parseStylesheet(css, source = "stylesheet", seen = new Map()) {
  const text = cleanCss(css, source);
  const rules = [];
  let index = 0;
  const skipWhitespace = () => {
    while (index < text.length && /\s/.test(text[index])) index += 1;
  };

  while (true) {
    skipWhitespace();
    if (index === text.length) break;
    const open = text.indexOf("{", index);
    if (open === -1) throw new Error(`${source}: missing rule opening brace`);
    const selectors = text.slice(index, open).split(",").map((part) => part.trim());
    for (const selector of selectors) {
      if (!/^(?::[a-zA-Z-]+|[a-zA-Z][a-zA-Z0-9-]*|\[[a-zA-Z0-9_-]+=(["'])[a-zA-Z0-9_-]+\1\])$/.test(selector)) {
        throw new Error(`${source}: unsupported or malformed selector ${JSON.stringify(selector)}`);
      }
    }
    index = open + 1;
    const declarations = [];
    while (true) {
      skipWhitespace();
      if (index >= text.length) throw new Error(`${source}: missing rule closing brace`);
      if (text[index] === "}") {
        index += 1;
        break;
      }
      const property = /^--[a-zA-Z0-9_-]+\s*:/.exec(text.slice(index));
      if (!property) {
        throw new Error(`${source}: unsupported or malformed declaration near ${JSON.stringify(text.slice(index, index + 50))}`);
      }
      const name = property[0].slice(0, -1).trim();
      if (seen.has(name)) {
        throw new Error(`${source}: duplicate declaration ${name}; first declared in ${seen.get(name)}`);
      }
      seen.set(name, source);
      index += property[0].length;
      const start = index;
      let depth = 0;
      while (index < text.length) {
        const character = text[index];
        if (character === '"' || character === "'") {
          index = stringEnd(text, index, source);
          continue;
        }
        if (character === "(") {
          depth += 1;
        } else if (character === ")") {
          if (depth === 0) throw new Error(`${source}: unmatched closing parenthesis in ${name}`);
          depth -= 1;
        } else if (character === ";" && depth === 0) {
          break;
        } else if (!/[a-zA-Z0-9_#%.,\s+\-*/;]/.test(character)) {
          throw new Error(`${source}: unsupported or malformed value in ${name}`);
        }
        index += 1;
      }
      if (index === text.length || depth !== 0) {
        throw new Error(`${source}: unterminated value in ${name}`);
      }
      const value = text.slice(start, index).trim();
      if (!value) throw new Error(`${source}: empty value in ${name}`);
      declarations.push({ name, value });
      index += 1;
    }
    rules.push({ selectors, declarations });
  }
  return rules;
}
