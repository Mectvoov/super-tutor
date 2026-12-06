export interface ThinkFilterChunk {
  readonly thinking: string;
  readonly content: string;
}

const OPEN_TAG = '<think>';
const CLOSE_TAG = '</think>';

function trailingPrefixLength(text: string, tag: string): number {
  const maxCheck = Math.min(text.length, tag.length - 1);
  for (let len = maxCheck; len > 0; len -= 1) {
    if (text.endsWith(tag.slice(0, len))) {
      return len;
    }
  }
  return 0;
}

/**
 * Stateful streaming filter that splits inline `<think>...</think>` blocks
 * across arbitrary chunk boundaries into separate thinking and content streams.
 */
export class ThinkFilter {
  private insideThink = false;
  private carry = '';

  push(chunk: string): ThinkFilterChunk {
    if (!chunk) {
      return { thinking: '', content: '' };
    }

    let buffer = this.carry + chunk;
    this.carry = '';
    let thinking = '';
    let content = '';

    while (buffer.length > 0) {
      if (this.insideThink) {
        const closeIdx = buffer.indexOf(CLOSE_TAG);
        if (closeIdx !== -1) {
          thinking += buffer.slice(0, closeIdx);
          buffer = buffer.slice(closeIdx + CLOSE_TAG.length);
          this.insideThink = false;
          continue;
        }
        const prefixLen = trailingPrefixLength(buffer, CLOSE_TAG);
        if (prefixLen > 0) {
          thinking += buffer.slice(0, buffer.length - prefixLen);
          this.carry = buffer.slice(buffer.length - prefixLen);
        } else {
          thinking += buffer;
        }
        break;
      }

      const openIdx = buffer.indexOf(OPEN_TAG);
      if (openIdx !== -1) {
        content += buffer.slice(0, openIdx);
        buffer = buffer.slice(openIdx + OPEN_TAG.length);
        this.insideThink = true;
        continue;
      }
      const prefixLen = trailingPrefixLength(buffer, OPEN_TAG);
      if (prefixLen > 0) {
        content += buffer.slice(0, buffer.length - prefixLen);
        this.carry = buffer.slice(buffer.length - prefixLen);
      } else {
        content += buffer;
      }
      break;
    }

    return { thinking, content };
  }

  flush(): ThinkFilterChunk {
    const remaining = this.carry;
    this.carry = '';
    if (!remaining) {
      return { thinking: '', content: '' };
    }
    return this.insideThink
      ? { thinking: remaining, content: '' }
      : { thinking: '', content: remaining };
  }

  get isInsideThink(): boolean {
    return this.insideThink;
  }
}

export function stripThinkingTags(text: string): string {
  const filter = new ThinkFilter();
  const body = filter.push(text);
  const tail = filter.flush();
  return (body.content + tail.content).trim();
}
