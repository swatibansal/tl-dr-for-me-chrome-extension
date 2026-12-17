// A persona is structured data, not just a name. Custom personas use the same shape.

export const BUILT_IN_PERSONAS = [
  {
    id: 'child',
    name: 'Child',
    audience: 'a curious 8-year-old',
    tone: 'warm, simple and concrete; short sentences; everyday comparisons',
    focus: 'what the page is about and why it matters, with no jargon at all',
  },
  {
    id: 'college',
    name: 'College student',
    audience: 'an undergraduate new to this subject',
    tone: 'clear and conversational, like a good study guide',
    focus: 'the core concepts, how they connect, and what would be worth remembering for an exam',
  },
  {
    id: 'professional',
    name: 'Professional',
    audience: 'a busy professional outside this specific field',
    tone: 'concise and neutral',
    focus: 'the main claims, the evidence behind them, and practical implications',
  },
  {
    id: 'junior-engineer',
    name: 'Junior engineer',
    audience: 'a software engineer in their first two years',
    tone: 'practical and encouraging; define terms a junior may not know',
    focus: 'how things work, concrete steps or examples, and common pitfalls',
  },
  {
    id: 'manager',
    name: 'Manager',
    audience: 'an engineering or business manager who must make decisions',
    tone: 'direct and outcome-oriented',
    focus: 'impact, risk, cost, timelines, and any decision or follow-up required',
  },
  {
    id: 'skeptic',
    name: 'Skeptic',
    audience: 'a critical reader who checks claims before accepting them',
    tone: 'measured and precise',
    focus: 'what is claimed, how well each claim is supported by the page, and what is missing',
  },
];

/** Output languages. `auto` keeps the page's language. */
export const LANGUAGES = {
  auto: { label: 'Same as page', name: null },
  hi: { label: 'Hindi', name: 'Hindi' },
  es: { label: 'Spanish', name: 'Spanish' },
  fr: { label: 'French', name: 'French' },
};

export const LENGTHS = {
  short: { label: 'Short', keyPoints: 3 },
  medium: { label: 'Medium', keyPoints: 5 },
  detailed: { label: 'Detailed', keyPoints: 7 },
};

/** Turn free text typed by the user into a persona object. */
export function customPersona(description) {
  const text = String(description || '').trim().slice(0, 300);
  return {
    id: 'custom:' + text.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40),
    name: text.length > 28 ? text.slice(0, 27) + '…' : text,
    audience: text,
    tone: 'whatever suits this reader best',
    focus: 'what this reader would care about most',
    custom: true,
  };
}
