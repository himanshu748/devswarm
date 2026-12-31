const VIEWPORT = '<meta name="viewport" content="width=device-width, initial-scale=1">';

// Skip comments and raw-text elements before looking for real head and meta tags.
const TAG = /<!--[\s\S]*?(?:-->|$)|<(script|style|title|textarea)(?=[\s/>])(?:[^"'<>]|"[^"]*"|'[^']*')*>[\s\S]*?(?:<\/\1\s*>|$)|<(\/?)([a-z][\w:-]*)(?=[\s/>])((?:[^"'<>]|"[^"]*"|'[^']*')*)>/gi;
// Browsers retain equals signs in unquoted values such as content=width=980.
const ATTR = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+)))?/g;

export function normalizeViewport(html) {
  let headEnd = null;
  let found = false;
  let templateDepth = 0;
  const normalized = html.replace(TAG, (tag, _raw, closing, name, attrs, offset) => {
    name = name?.toLowerCase();
    if (name === 'template') {
      templateDepth = Math.max(0, templateDepth + (closing ? -1 : 1));
    }
    if (templateDepth || closing) return tag;
    if (name === 'head') headEnd ??= offset + tag.length;
    if (name !== 'meta') return tag;

    let viewportName;
    let content;
    for (const match of attrs.matchAll(ATTR)) {
      const [, key, double, single, bare] = match;
      if (key.toLowerCase() === 'name') viewportName ??= double ?? single ?? bare ?? '';
      if (key.toLowerCase() === 'content') content ??= match;
    }
    if (viewportName?.trim().toLowerCase() !== 'viewport') return tag;
    if (found) return '';
    found = true;

    const [, , double, single, bare] = content ?? [];
    const value = double ?? single ?? bare ?? '';
    let hasWidth = false;
    let hasScale = false;
    let fixed = value.replace(/(^|[,;])(\s*)(width|initial-scale)(\s*=\s*)([^,;]*?)(\s*)(?=[,;]|$)/gi,
      (directive, separator, space, key, equals, setting, trailing) => {
        const isWidth = key.toLowerCase() === 'width';
        if (isWidth) hasWidth = true;
        else hasScale = true;
        const valid = isWidth ? /^device-width$/i.test(setting) : /^1(?:\.0+)?$/.test(setting);
        const normalized = isWidth ? 'device-width' : '1';
        return valid ? directive : separator + space + key + equals + normalized + trailing;
      });
    if (hasWidth && fixed === value) return tag;
    if (!hasWidth) fixed = fixed.trim() ? 'width=device-width, ' + fixed : 'width=device-width';
    if (!hasScale) fixed += ', initial-scale=1';

    // Keep the original tag and other attributes when its content needs repair.
    const attrsStart = tag.length - attrs.length - 1;
    if (!content) return tag.slice(0, attrsStart) + ' content="' + fixed + '"' + tag.slice(attrsStart);
    const start = attrsStart + content.index;
    const prefix = content[0].match(/^[^\s=/>]+\s*=\s*/)?.[0] ?? content[1] + '=';
    const quote = single === undefined ? '"' : "'";
    return tag.slice(0, start) + prefix + quote + fixed + quote + tag.slice(start + content[0].length);
  });

  if (found || headEnd === null) return normalized;
  return html.slice(0, headEnd) + '\n' + VIEWPORT + html.slice(headEnd);
}
