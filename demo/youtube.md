# YouTube listing for the demo video

Timestamps match `tl-dr-for-me-demo-v2.mp4` (3:02). Make the repository public before publishing,
or the links below will 404 for viewers.

## Title (pick one, under 100 characters)

1. tl;dr-for-me: Free Chrome extension that summarizes any page or PDF for the reader you choose
2. Summarize any web page or PDF with Claude, GPT or Gemini, in Chrome's side panel (free, open source)
3. AI summaries written for your reader: tl;dr-for-me Chrome extension demo (bring your own API key)

## Description

tl;dr-for-me is a free, open-source Chrome extension that summarizes the web page or PDF you are
reading, written for the reader you choose: a child, a college student, a professional, a junior
engineer, a manager, a skeptic, or anyone you describe in your own words. It works with Claude,
GPT or Gemini using your own API key. No account, no tracking, no server in between.

Get it: https://github.com/swatibansal/tl-dr-for-me-chrome-extension

What you will see in this demo (live Gemini output on three 2026 arXiv papers):

0:00 Intro
0:16 Open it from the toolbar icon, Alt+Shift+S, or the right-click menu
0:23 Add your own API key and pick a model (Claude, OpenAI or Gemini)
0:37 Right-click → Summarize for → Child: a LoRA paper, streamed as it is written
0:48 Check the sources and ask follow-up questions answered from the page
1:05 Export: copy as rich text or Markdown, email, download, or save as PDF
1:15 PDFs, custom readers and other languages: a Mixture-of-Experts paper in detail, a JEPA paper for a skeptical CFO in Hindi
1:40 Private by design: webmail, banks, payments and password managers are never read
1:57 Searchable history of your summaries, kept on your computer
2:05 Feature recap
2:49 How to install

Features
• Six built-in readers, or describe your own ("a skeptical CFO", "my grandmother")
• Short, medium or detailed; the whole page or just the text you select
• Output in the page's language, or in Hindi, Spanish or French
• Every key point quotes the page; click "source" to jump to the passage
• Follow-up questions answered from the page, not the open internet
• PDFs: text extracted locally, scans read by the model
• Right-click menu and keyboard shortcut (Alt+Shift+S; Option+Shift+S on a Mac)
• Export as rich text, Markdown, email, PDF or a .md file
• Searchable history; a blocked-site list for sensitive sites
• Replies validated against a strict JSON schema, retried once on failure

Install (Chrome 116 or later, no build step)
1. Clone the repository and open chrome://extensions
2. Turn on Developer mode and choose "Load unpacked"
3. Paste a Claude, OpenAI or Gemini key in Settings, then click Summarize

Papers shown
• Bayesian-LoRA: Probabilistic Low-Rank Adaptation of Large Language Models (arXiv 2601.21003)
• DAG-MoE: From Simple Mixture to Structural Aggregation in Mixture-of-Experts (arXiv 2606.01062)
• A Lightweight Library for Energy-Based Joint-Embedding Predictive Architectures (arXiv 2602.03604)

Built with pdf.js and Readability. Star the repo, open an issue, or add a reader of your own.

#ChromeExtension #AISummarizer #OpenSource #Gemini #Claude #ChatGPT #ArXiv #PDF #Productivity

## Tags (comma-separated, under 500 characters total)

chrome extension, ai summarizer, summarize web page, summarize pdf, article summarizer, tldr,
chrome side panel, open source chrome extension, gemini api, claude api, openai api, bring your
own key, arxiv, research paper summary, explain like im five, reading assistant, productivity
tools, browser extension demo, pdf summarizer chrome, summarize in hindi, llm tools, developer
tools, privacy first

## Settings

- Category: Science & Technology
- Language: English; the video has no spoken dialogue other than narration, so upload the
  narration text as captions if you want searchable subtitles (the lines are in `demo/record.js`)
- Thumbnail: a frame around 0:40 (side panel streaming the child summary beside the arXiv page)
  with the text "Any page. Any reader. Your key." and the extension name
- Pinned comment: the install steps and the repository link
- End screen (last 20 s, the "How to install" slide): link to the repository in the description
