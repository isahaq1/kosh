/** Messages of Knowledge › Ask (namespace `knowledge`), in English and Bangla. */
export const messages: Readonly<Record<string, object>> = {
  en: {
    askTitle: 'Ask Knowledge',
    askIntro:
      'Ask a question: the AI assistant answers from the articles you may read, and names the ones it used.',
    question: 'Your question',
    ask: 'Ask',
    asking: 'Asking…',
    answer: 'Answer',
    sources: 'From these articles',
    noArticle: 'No article you may read has the words of your question.',
    aiNote_one:
      'Written by the AI assistant from {{count}} article. Check the article before relying on it.',
    aiNote_other:
      'Written by the AI assistant from {{count}} articles. Check the articles before relying on them.',
    state_off:
      'The AI assistant is not switched on for this company. An administrator switches it on in Settings › AI assistant.',
    state_budget: 'The AI assistant has used this month’s budget for the company.',
    state_refused: 'The AI assistant did not answer this question.',
    state_failed: 'The AI assistant did not answer. Try again in a moment.',
  },
  bn: {
    askTitle: 'নলেজকে জিজ্ঞাসা করুন',
    askIntro:
      'একটি প্রশ্ন করুন: আপনি যে নিবন্ধগুলো পড়তে পারেন সেগুলো থেকে AI সহকারী উত্তর দেয় এবং কোনগুলো ব্যবহার করেছে তা জানায়।',
    question: 'আপনার প্রশ্ন',
    ask: 'জিজ্ঞাসা করুন',
    asking: 'জিজ্ঞাসা করা হচ্ছে…',
    answer: 'উত্তর',
    sources: 'এই নিবন্ধগুলো থেকে',
    noArticle: 'আপনি পড়তে পারেন এমন কোনো নিবন্ধে আপনার প্রশ্নের শব্দগুলো নেই।',
    aiNote_one: 'AI সহকারী {{count}}টি নিবন্ধ থেকে লিখেছে। এর ওপর নির্ভর করার আগে নিবন্ধটি দেখে নিন।',
    aiNote_other: 'AI সহকারী {{count}}টি নিবন্ধ থেকে লিখেছে। এর ওপর নির্ভর করার আগে নিবন্ধগুলো দেখে নিন।',
    state_off:
      'এই কোম্পানির জন্য AI সহকারী চালু নেই। একজন অ্যাডমিনিস্ট্রেটর Settings › AI assistant-এ এটি চালু করেন।',
    state_budget: 'AI সহকারী এই কোম্পানির এ মাসের বাজেট শেষ করেছে।',
    state_refused: 'AI সহকারী এই প্রশ্নের উত্তর দেয়নি।',
    state_failed: 'AI সহকারী উত্তর দেয়নি। একটু পরে আবার চেষ্টা করুন।',
  },
};
