import { describe, expect, it } from 'vitest';
import { extractSingleFileHtml } from './single-file-html.js';

const html = '<!doctype html><html lang="he" dir="rtl"><head><title>Tasks</title></head><body><button>Add</button><script>document.body.dataset.ready="yes"</script></body></html>';
const fence = (value = html) => `\`\`\`html\n${value}\n\`\`\``;

describe('single-file HTML format selection', () => {
  it('preserves the existing raw and whole-fence formats without rewriting HTML', () => {
    expect(extractSingleFileHtml(`  ${html}\n`)).toBe(html);
    expect(extractSingleFileHtml(`\n${fence()}\n`)).toBe(html);
    expect(extractSingleFileHtml('<html><body>Review this incomplete raw file')).toBe('<html><body>Review this incomplete raw file');
    expect(extractSingleFileHtml(fence('<html><body>Review this incomplete fenced file'))).toBe('<html><body>Review this incomplete fenced file');
  });

  it.each([
    `Here is the complete app.\n\n${fence()}\n\nSave it as index.html and try Add.`,
    `הנה האפליקציה המלאה:\n${fence()}`,
    `${fence()}\nThe form works locally; please review it.`,
    `Delivery notes\r\n\r\n\`\`\`HTML\r\n${html}\r\n\`\`\`\r\n\r\nTry the app.`,
  ])('unwraps one complete explained HTML file and leaves its recorded response unchanged', source => {
    const recorded = source;
    expect(extractSingleFileHtml(source)).toBe(html);
    expect(source).toBe(recorded);
  });

  it('does not mistake document strings in closed scripts or comments for separate HTML apps', () => {
    const app = '<!doctype html><html><head><title>Example: <html></title></head><body><!-- <html></html> --><script>const template = "<!doctype html><html><body>Example</body></html>"; const note = "<!--";</script></body></html>';
    expect(extractSingleFileHtml(fence(app))).toBe(app);
    expect(extractSingleFileHtml(`Complete application:\n${fence(app)}\nReview it.`)).toBe(app);
  });

  it.each([
    `${fence()}\n${fence(html.replace('Tasks', 'Alternative'))}`,
    `${fence()}\n\`\`\`css\nbody { color: red; }\n\`\`\``,
    fence(html + html),
    `Two versions:\n${fence()}\n${fence(html.replace('Tasks', 'Alternative'))}`,
    `Separate files:\n${fence()}\n\`\`\`css\nbody { color: red; }\n\`\`\``,
    `Script first:\n\`\`\`js\nconst answer = 42;\n\`\`\`\n${fence()}`,
    `Wrong language:\n\`\`\`javascript\n${html}\n\`\`\``,
    `Wrong fence:\n~~~html\n${html}\n~~~`,
    `Missing fence end:\n\`\`\`html\n${html}`,
    `Incomplete root:\n${fence('<!doctype html><html><body>Still generating')}`,
    `Missing root:\n${fence('<!doctype html><body>No opening HTML root</body></html>')}`,
    `Incomplete doctype:\n${fence('<!doctype html<html><body>Broken prefix</body></html>')}`,
    `Unclosed script:\n${fence('<html><body><script>unfinished()\n</body></html>')}`,
    `Unclosed style:\n${fence('<html><head><style>body{color:red}\n</head><body></body></html>')}`,
    `Unclosed text area:\n${fence('<html><body><textarea>Still text\n</body></html>')}`,
    `Unclosed title:\n${fence('<html><head><title>Still text\n</head><body></body></html>')}`,
    `Unclosed comment:\n${fence('<html><body><!-- Still commented\n</body></html>')}`,
    `Two documents in one file:\n${fence(html + html)}`,
    `Repeated root:\n${fence('<html><html><body>Two roots</body></html>')}`,
    `Two doctypes:\n${fence('<!doctype html><!doctype html><html></html>')}`,
    `Extra document outside:\n${fence()}\n<html><body>Another page</body></html>`,
    `<button>Outside fragment</button>\n${fence()}`,
    `Fragment:\n${fence('<main>Not a complete document</main>')}`,
    `Only prose. The response has no app yet.`,
  ])('keeps ambiguous, multi-file and incomplete explained output as readable source', source => {
    expect(extractSingleFileHtml(source)).toBeNull();
  });
});
