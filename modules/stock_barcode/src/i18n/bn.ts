/** Bangla for the module's labels, keyed by their English text (RFC 0023 §3.1; `pnpm i18n:extract`). */
export const bn: Readonly<Record<string, string>> = {
  'A batch is done when each of its transfers is validated or cancelled.':
    'প্রতিটি স্থানান্তর যাচাই বা বাতিল হলে তবেই ব্যাচ সম্পন্ন হয়।',
  'A batch starts with at least one transfer, each confirmed and of the batch’s warehouse and kind.':
    'ব্যাচ শুরু করতে অন্তত একটি স্থানান্তর লাগে, প্রতিটি নিশ্চিত এবং ব্যাচের গুদাম ও ধরনের।',
  'A wave takes at least one transfer and one line, from today on.':
    'একটি ওয়েভ আজ থেকে অন্তত একটি স্থানান্তর ও একটি লাইন নেয়।',
  Active: 'সক্রিয়',
  'At most (lines)': 'সর্বোচ্চ (লাইন)',
  'At most (transfers)': 'সর্বোচ্চ (স্থানান্তর)',
  Barcode: 'বারকোড',
  Batch: 'ব্যাচ',
  'Batch done': 'ব্যাচ সম্পন্ন',
  'Batches and waves': 'ব্যাচ ও ওয়েভ',
  Cancel: 'বাতিল করুন',
  Cancelled: 'বাতিল',
  Carrier: 'পরিবহনকারী',
  Company: 'কোম্পানি',
  Contact: 'পরিচিতি',
  Counted: 'গোনা হয়েছে',
  'Created At': 'তৈরির সময়',
  'Created By': 'তৈরি করেছেন',
  Deliveries: 'ডেলিভারি',
  'Device reference': 'ডিভাইসের রেফারেন্স',
  'Display Name': 'প্রদর্শিত নাম',
  Done: 'সম্পন্ন',
  Draft: 'খসড়া',
  'Draft while its transfers are chosen; in progress once the walk has started; done when every transfer is.':
    'স্থানান্তর বাছাইয়ের সময় খসড়া; হাঁটা শুরু হলে চলমান; প্রতিটি স্থানান্তর সম্পন্ন হলে সম্পন্ন।',
  'Every hour, a wave is made of what is ready — unless one of this rule is still open.':
    'প্রতি ঘণ্টায় যা প্রস্তুত তা দিয়ে একটি ওয়েভ তৈরি হয় — যদি না এই নিয়মের একটি এখনো খোলা থাকে।',
  'Filled in with the Scanner: validated there, a line nobody scanned goes to the backorder.':
    'স্ক্যানার দিয়ে পূরণ করা: সেখানে যাচাই করলে যে লাইন কেউ স্ক্যান করেনি তা ব্যাকঅর্ডারে যায়।',
  ID: 'আইডি',
  'In progress': 'চলমান',
  'Internal moves': 'অভ্যন্তরীণ স্থানান্তর',
  Line: 'লাইন',
  'Make waves by itself': 'নিজে থেকে ওয়েভ তৈরি করুক',
  Mine: 'আমার',
  Name: 'নাম',
  Note: 'নোট',
  'Only transfers of this carrier (as written on the transfer); every carrier when empty.':
    'শুধু এই পরিবহনকারীর স্থানান্তর (স্থানান্তরে যেমন লেখা); খালি থাকলে সব পরিবহনকারী।',
  Open: 'খোলা',
  'Page {{page}} of {{pages}}': 'পৃষ্ঠা {{page}} / {{pages}}',
  'Picked by': 'তুলছেন',
  'Picking list': 'তোলার তালিকা',
  Quantity: 'পরিমাণ',
  Receipts: 'প্রাপ্তি',
  Reference: 'রেফারেন্স',
  Scan: 'স্ক্যান',
  Scanned: 'স্ক্যান করা',
  'Scanned at': 'স্ক্যানের সময়',
  'Scanned by': 'স্ক্যান করেছেন',
  Scanner: 'স্ক্যানার',
  'Scanner (scan transfers)': 'স্ক্যানার (স্থানান্তর স্ক্যান করা)',
  Scheduled: 'নির্ধারিত',
  'Scheduled within (days)': 'কত দিনের মধ্যে নির্ধারিত',
  'Several confirmed transfers of one warehouse and kind, picked in one walk on the Scanner: each gets a tote when the batch starts.':
    'একই গুদাম ও ধরনের কয়েকটি নিশ্চিত স্থানান্তর, স্ক্যানারে এক হাঁটায় তোলা হয়: ব্যাচ শুরু হলে প্রতিটি একটি টোট পায়।',
  Size: 'আকার',
  'Source document': 'উৎস নথি',
  Start: 'শুরু করুন',
  State: 'অবস্থা',
  Status: 'অবস্থা',
  'The batch or wave this transfer is picked in, with others, in one walk.':
    'যে ব্যাচ বা ওয়েভে এই স্থানান্তর অন্যদের সঙ্গে এক হাঁটায় তোলা হয়।',
  'The kind of transfers picked together: one kind in one walk.':
    'একসঙ্গে তোলা স্থানান্তরের ধরন: এক হাঁটায় এক ধরন।',
  'The kind of transfers the wave takes: one kind in one walk.':
    'ওয়েভ যে ধরনের স্থানান্তর নেয়: এক হাঁটায় এক ধরন।',
  'The number of the tote this transfer is sorted into while its batch is picked.':
    'ব্যাচ তোলার সময় এই স্থানান্তর যে টোটে সাজানো হয় তার নম্বর।',
  Tote: 'টোট',
  Transfer: 'স্থানান্তর',
  Transfers: 'স্থানান্তর',
  'Transfers scheduled up to this many days from today are taken: 0 is today and what is late.':
    'আজ থেকে এত দিনের মধ্যে নির্ধারিত স্থানান্তর নেওয়া হয়: 0 মানে আজকের ও দেরি হওয়াগুলো।',
  'Updated At': 'হালনাগাদের সময়',
  'Updated By': 'হালনাগাদ করেছেন',
  'Walk order': 'হাঁটার ক্রম',
  Warehouse: 'গুদাম',
  'Wave rule': 'ওয়েভের নিয়ম',
  'Wave rules': 'ওয়েভের নিয়ম',
  Waves: 'ওয়েভ',
  'What a wave takes: the confirmed transfers of this warehouse and kind, scheduled within the days, whose stock is all reserved — the oldest first.':
    'ওয়েভ যা নেয়: এই গুদাম ও ধরনের নিশ্চিত স্থানান্তর, দিনের মধ্যে নির্ধারিত, যার সব মজুত সংরক্ষিত — পুরোনোটি আগে।',
  'What the label on the shelf says: scanned to say where goods are taken from or put.':
    'তাকের লেবেলে যা লেখা: পণ্য কোথা থেকে নেওয়া বা কোথায় রাখা হচ্ছে তা জানাতে স্ক্যান করা হয়।',
  'Where the location comes on the walk through the warehouse: the lowest first, then by name.':
    'গুদামে হাঁটার পথে অবস্থানটি কখন আসে: ছোট সংখ্যা আগে, তারপর নাম অনুযায়ী।',
  'Whether the scan was added to its line; when not, the reason says why.':
    'স্ক্যানটি তার লাইনে যোগ হয়েছে কি না; না হলে কারণে বলা আছে কেন।',
  'Why not': 'কেন নয়',
};
