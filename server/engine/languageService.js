/**
 * Multilingual Understanding & Fuzzy Spell-Correction Service
 *
 * 1. Normalizes Unicode numerals from any script (Bangla, Arabic-Indic, Devanagari, etc.) -> ASCII 0-9.
 * 2. Detects human script/language and translates non-English queries via live translation
 *    with a zero-dependency built-in multilingual dictionary fallback (for offline / fast sync paths).
 * 3. Fixes common typos and spelling mistakes via exact typo rules + bounded Damerau-Levenshtein
 *    fuzzy matching while carefully preserving proper nouns and domain entities.
 * 4. Translates assistant replies back into the user's language when they wrote in a non-English language.
 */

const DIGIT_SCRIPT_OFFSETS = [
  [0x09e6, 0x09ef], // Bengali
  [0x0660, 0x0669], // Arabic-Indic
  [0x06f0, 0x06f9], // Extended Arabic-Indic / Persian
  [0x0966, 0x096f], // Devanagari
  [0x0a66, 0x0a6f], // Gurmukhi
  [0x0ae6, 0x0aef], // Gujarati
  [0x0b66, 0x0b6f], // Oriya
  [0x0be6, 0x0bef], // Tamil
  [0x0c66, 0x0c6f], // Telugu
  [0x0ce6, 0x0cef], // Kannada
  [0x0d66, 0x0d6f], // Malayalam
  [0x0e50, 0x0e59], // Thai
  [0xff10, 0xff19], // Fullwidth digits
];

export function normalizeUnicodeDigits(input) {
  let out = '';
  for (const ch of String(input || '')) {
    const code = ch.charCodeAt(0);
    let mapped = ch;
    for (const [start, end] of DIGIT_SCRIPT_OFFSETS) {
      if (code >= start && code <= end) {
        mapped = String(code - start);
        break;
      }
    }
    out += mapped;
  }
  return out;
}

const NUMBER_WORD_MAP = {
  one: '1', two: '2', three: '3', four: '4', five: '5',
  six: '6', seven: '7', eight: '8', nine: '9', ten: '10',
  eleven: '11', twelve: '12', fifteen: '15', twenty: '20',
  // Bangla / Hindi / Urdu
  এক: '1', একটা: '1', একটি: '1', দুই: '2', দুটো: '2', দুটি: '2',
  তিন: '3', তিনটি: '3', চার: '4', চারটি: '4', পাঁচ: '5', পাঁচটি: '5',
  ছয়: '6', সাত: '7', আট: '8', নয়: '9', দশ: '10', দশটি: '10',
  एक: '1', दो: '2', तीन: '3', चार: '4', पांच: '5', पाँच: '5',
  छह: '6', सात: '7', आठ: '8', नौ: '9', दस: '10',
  ek: '1', dui: '2', tin: '3', char: '4', pach: '5', paach: '5', dosh: '10',
  // Spanish / French / German / Portuguese
  uno: '1', una: '1', dos: '2', tres: '3', cuatro: '4', cinco: '5', diez: '10',
  un: '1', une: '1', deux: '2', trois: '3', quatre: '4', cinq: '5', dix: '10',
  eins: '1', zwei: '2', drei: '3', vier: '4', fünf: '5', zehn: '10',
};

export function extractNumberValue(rawText) {
  const normalized = normalizeUnicodeDigits(rawText);
  const digitMatch = normalized.match(/-?\d+/);
  if (digitMatch) return parseInt(digitMatch[0], 10);

  const tokens = normalized.toLowerCase().split(/[\s,.;:!?]+/).filter(Boolean);
  for (const tok of tokens) {
    if (NUMBER_WORD_MAP[tok]) return parseInt(NUMBER_WORD_MAP[tok], 10);
  }
  return null;
}

// Offline multilingual phrase -> English intent normalization (supports native scripts + common transliterations)
const MULTILINGUAL_INTENT_REPLACEMENTS = [
  // Greetings & conversation
  [/আসসালামু\s*আলাইকুম|সালাম|হ্যালো|হাই|নমস্কার|কেমন\s*আছো|কেমন\s*আছেন/gu, 'hello how are you'],
  [/नमस्ते|नमस्कार|हैलो|कैसे\s*हो|कैसे\s*हैं/gu, 'hello how are you'],
  [/السلام\s*عليكم|مرحبا|أهلا|كيف\s*حالك/gu, 'hello how are you'],
  [/hola|buenos\s+d[ií]as|c[oó]mo\s+est[aá]s/gi, 'hello how are you'],
  [/bonjour|salut|comment\s+[çc]a\s+va/gi, 'hello how are you'],
  [/hallo|guten\s+tag|wie\s+geht(?:'s|\s+es\s+dir)?/gi, 'hello how are you'],
  [/ol[aá]|tudo\s+bem|como\s+vai/gi, 'hello how are you'],
  [/merhaba|nas[iı]ls[iı]n/gi, 'hello how are you'],
  [/привет|здравствуй(?:те)?|как\s+дела/gi, 'hello how are you'],
  [/こんにちは|こんばんは|お元気ですか/gu, 'hello how are you'],
  [/你好|您好|你好吗/gu, 'hello how are you'],
  [/안녕하세요|안녕/gu, 'hello how are you'],

  // Yes / Confirm / No / Cancel
  [/^(?:হ্যাঁ|হ্যা|জি|জ্বি|অবশ্যই|নিশ্চয়ই|ঠিক\s*আছে|কনফার্ম)[.!?।]*$/iu, 'yes'],
  [/^(?:না|নাহ|না\s*ধন্যবাদ|বাদ\s*দাও|থাক)[.!?।]*$/iu, 'no'],
  [/^(?:हाँ|हा|जी|जरूर|ठीक\s*है)[.!?।]*$/iu, 'yes'],
  [/^(?:नहीं|ना|मत\s*करो)[.!?।]*$/iu, 'no'],
  [/^(?:نعم|أيوه|أكيد|موافق|حسنا)[.!?؟]*$/iu, 'yes'],
  [/^(?:لا|كلا|إلغاء)[.!?؟]*$/iu, 'no'],
  [/^(?:s[ií]|claro|vale|confirmar|de\s+acuerdo)[.!?]*$/i, 'yes'],
  [/^(?:oui|d'accord|ouais|bien\s+s[uû]r)[.!?]*$/i, 'yes'],
  [/^(?:ja|jawohl|klar|sicher|einverstanden)[.!?]*$/i, 'yes'],
  [/^(?:sim|claro|tudo\s+bem)[.!?]*$/i, 'yes'],
  [/^(?:да|конечно|хорошо)[.!?]*$/i, 'yes'],
  [/^(?:はい|うん|そうです)[.!?。]*$/u, 'yes'],
  [/^(?:是|好的|好|确认)[.!?。]*$/u, 'yes'],
  [/^(?:네|예|좋아요)[.!?]*$/u, 'yes'],
  [/^(?:evet|tamam|onayla)[.!?]*$/i, 'yes'],
  [/^(?:hay[iı]r|yok|iptal)[.!?]*$/i, 'no'],
  [/^(?:нет|отмена)[.!?]*$/i, 'no'],
  [/^(?:いいえ|だめ|キャンセル)[.!?。]*$/u, 'no'],
  [/^(?:不|不是|不要|取消)[.!?。]*$/u, 'no'],
  [/^(?:아니|아니요|취소)[.!?]*$/u, 'no'],

  // Research papers
  [/গবেষণাপত্র|গবেষণা\s*পেপার|রিসার্চ\s*পেপার|রিসার্চ/gu, ' research paper '],
  [/शोध\s*पत्र|रिसर्च\s*पेपर|रिसर्च/gu, ' research paper '],
  [/ورقة\s*بحثية|أوراق\s*بحثية|بحث\s*علمي/gu, ' research paper '],
  [/art[ií]culos?\s+de\s+investigaci[oó]n|investigaci[oó]n/gi, ' research paper '],
  [/articles?\s+de\s+recherche|recherche\s+scientifique/gi, ' research paper '],
  [/forschungsarbeit(?:en)?|forschung/gi, ' research paper '],
  [/artigos?\s+de\s+pesquisa|pesquisa\s+cient[ií]fica/gi, ' research paper '],
  [/научн\w*\s+стат\w*|исследовани\w*/gi, ' research paper '],
  [/研究論文|論文|研究/gu, ' research paper '],
  [/研究论文|论文/gu, ' research paper '],
  [/연구\s*논문|논문/gu, ' research paper '],

  // Weather
  [/আবহাওয়া|আবহাওয়ার|তাপমাত্রা|বৃষ্টি|আজকের\s*আবহাওয়া/gu, ' weather '],
  [/मौसम|तापमान|बारिश/gu, ' weather '],
  [/الطقس|طقس|درجة\s*الحرارة|المناخ/gu, ' weather '],
  [/el\s+clima|clima|tiempo|temperatura|pron[oó]stico/gi, ' weather '],
  [/m[eé]t[eé]o|temps\s+qu'il\s+fait|temp[eé]rature/gi, ' weather '],
  [/wetter|temperatur|wetterbericht/gi, ' weather '],
  [/tempo|previs[aã]o\s+do\s+tempo|clima/gi, ' weather '],
  [/hava\s+durumu|hava/gi, ' weather '],
  [/cuaca|suhu/gi, ' weather '],
  [/погода|прогноз\s+погоды|температура/gi, ' weather '],
  [/天気|気温|天気予報/gu, ' weather '],
  [/天气|气温|天气预报/gu, ' weather '],
  [/날씨|기온/gu, ' weather '],

  // Images / photos & Romanized Banglish / Hinglish media words
  [/ছবিগুলো|ছবি|ফটো|পিকচার|পিক|ওয়ালপেপার|চবি|ছবী/gu, ' image '],
  [/तस्वीरें|तस्वीर|फोटो|चित्र|इमेज/gu, ' image '],
  [/صور|صورة|فوتو/gu, ' image '],
  [/im[aá]genes|imagen|fotos?|fotograf[ií]as?/gi, ' image '],
  [/images|photo|photos/gi, ' image '],
  [/bilder|bild|fotos?/gi, ' image '],
  [/imagens|imagem|fotos?/gi, ' image '],
  [/resimler|resim|foto[gğ]raf(?:lar)?/gi, ' image '],
  [/gambar|foto/gi, ' image '],
  [/картинк[иа]|фотограф\w*|изображени\w*/gi, ' image '],
  [/画像|写真|イラスト/gu, ' image '],
  [/图片|照片|图像/gu, ' image '],
  [/이미지|사진|그림/gu, ' image '],
  [/\b(?:chobi|chhobi|chhobigulo|tasveer|tasveerein|tasvir|taswir|foto)\b/gi, ' image '],

  // Romanized Banglish / Hinglish common nouns & adjectives (including -er/-r suffixes)
  [/\b(?:gach|gacher|gachher|gachpala|ped|paudha)\b/gi, ' tree '],
  [/\b(?:ful|phul|phool|fuler|phuler|phooler)\b/gi, ' flower '],
  [/\b(?:pakhi|pakhir|pakheer|chidiya|pakshi)\b/gi, ' bird '],
  [/\b(?:biral|biraler|bilai|billi)\b/gi, ' cat '],
  [/\b(?:kukur|kukurer|kutta)\b/gi, ' dog '],
  [/\b(?:mach|machh|macher|machli)\b/gi, ' fish '],
  [/\b(?:pahar|paharer|pahaad|pahad)\b/gi, ' mountain '],
  [/\b(?:nodi|nodir|nadi)\b/gi, ' river '],
  [/\b(?:somudro|shomudro|samudro|sagor|sagorer|samundar)\b/gi, ' ocean '],
  [/\b(?:akash|akasher|aasman)\b/gi, ' sky '],
  [/\b(?:chand|chad|chander|chaand)\b/gi, ' moon '],
  [/\b(?:surjo|shurjo|surjer|sooraj)\b/gi, ' sun '],
  [/\b(?:tara|tarar|sitara)\b/gi, ' star '],
  [/\b(?:bristi|brishti|baarish|barish)\b/gi, ' rain '],
  [/\b(?:bagan|baganer|bagicha)\b/gi, ' garden '],
  [/\b(?:jongol|bon)\b/gi, ' forest '],
  [/\b(?:bari|barir|ghor|ghar)\b/gi, ' house '],
  [/\b(?:gari|garir|gaadi)\b/gi, ' car '],
  [/\b(?:prajapati|projapoti|titli)\b/gi, ' butterfly '],
  [/\b(?:sundor|shundor|soondor|khubsurat|sundar)\b/gi, ' beautiful '],
  [/\b(?:khabar|khawar|khana)\b/gi, ' food '],
  [/\b(?:pani|jol)\b/gi, ' water '],
  [/\b(?:dhakar)\b/gi, ' dhaka '],
  [/\b(?:bangladesher)\b/gi, ' bangladesh '],
  [/\b(?:abohawa|abhawa|abohoa|mausam)\b/gi, ' weather '],
  [/\b(?:jaiga|jayga|sthan|jagah)\b/gi, ' locations '],
  [/\b(?:gan|gaan|gaana|gaane)\b/gi, ' songs '],
  [/\b(?:boi|kitab|kitabein)\b/gi, ' books '],

  // Movies / locations / music / books
  [/মুভি|সিনেমা|চলচ্চিত্র/gu, ' movies '],
  [/फिल्में|फिल्म|मूवी|सिनेमा/gu, ' movies '],
  [/أفلام|فيلم/gu, ' movies '],
  [/pel[ií]culas?|cine/gi, ' movies '],
  [/জায়গা|স্থান|লোকেশন/gu, ' locations '],
  [/जगह|स्थान|लोकेशन/gu, ' locations '],
  [/أماكن|موقع/gu, ' locations '],
  [/lugares|sitios/gi, ' locations '],
  [/গান|সংগীত/gu, ' songs '],
  [/गाने|गीत|संगीत/gu, ' songs '],
  [/বই|উপন্যাস/gu, ' books '],
  [/किताबें|किताब|पुस्तक/gu, ' books '],

  // More / another / requests / search verbs
  [/আরো|আরও/gu, ' more '],
  [/और/gu, ' more '],
  [/المزيد/gu, ' more '],
  [/\b(?:m[aá]s|encore|mehr|mais|еще|ещё|daha\s+fazla|lagi|aro|koyekta)\b/gi, ' more '],
  [/もっと|さらに|更多|더/gu, ' more '],
  [/সার্চ\s*করো|সার্চ\s*করুন|খুঁজে\s*দাও|খুঁজো|গুগল\s*করো|গুগল/gu, ' search '],
  [/खोजो|सर्च\s*करो|गूगल/gu, ' search '],
  [/ابحث\s*عن|جوجل|بحث/gu, ' search '],
  [/\b(?:buscar|busca|chercher|cherche|suchen|suche|pesquisar|ara|cari|khujo|khojo)\b/gi, ' search '],
  [/গিভ\s*মি|দাও|দিন|দেখাও|বলো|জানাও|সাজেস্ট\s*করো|সাজেস্ট/gu, ' give me '],
  [/मुझे\s*दो|दिखाओ|बताओ|दो|सुझाव\s*दो/gu, ' give me '],
  [/أعطني|أرني|أخبرني/gu, ' give me '],
  [/\b(?:dame|mu[eé]strame|dime|donne-moi|montre-moi|gib\s+mir|zeig\s+mir|me\s+d[eê]|bana\s+ver|göster)\b/gi, ' give me '],
  [/\b(?:daw|dao|dijiye|dekhao|dekhaw|dekhan|pathao|bhejo|lagbe|chahiye|dikhao|batao)\b/gi, ' give me '],
  [/\b(?:amake|amk|mujhe|mujhko|humko)\b/gi, ' me '],
  [/\b(?:amar|amr|meri|mere)\b/gi, ' my '],
  [/\b(?:ekta|ekti)\b/gi, ' 1 '],
  [/\b(?:aajker|ajker|aaj|aj)\b/gi, ' today '],
  [/\b(?:kemon|acho|achen|ache|ajke|gulo|gula|koro|korun)\b/gi, ' '],
  [/আমাকে|আমার|এর|টি|টা|গুলো|কেমন\s*আছে|আজকের|আজ/gu, ' '],
  [/मुझे|की|के|का|कैसा\s*है|आज\s*का|आज/gu, ' '],
];

// Explicit common spelling mistakes & shorthand variants
const EXACT_TYPO_MAP = {
  // Confirmation / greetings
  yess: 'yes', yesss: 'yes', yse: 'yes', ys: 'yes', yha: 'yes', yepp: 'yep', yupp: 'yup',
  confrim: 'confirm', confim: 'confirm', cnfrm: 'confirm', cofirm: 'confirm', comfirm: 'confirm',
  cnfirm: 'confirm', confirrm: 'confirm', okk: 'ok', okey: 'okay', okie: 'okay', plss: 'please',
  plz: 'please', pls: 'please', plese: 'please', plesea: 'please', pleas: 'please',
  noo: 'no', nooo: 'no', nopp: 'nope', cansel: 'cancel', cancle: 'cancel', cancl: 'cancel',
  helo: 'hello', hlw: 'hello', hllo: 'hello', hellow: 'hello', hii: 'hi', hiii: 'hi', heyy: 'hey',
  tnx: 'thanks', thnx: 'thanks', thnks: 'thanks', thanku: 'thank you', thnk: 'thank',
  apreciate: 'appreciate', appreciat: 'appreciate',

  // Request verbs
  gim: 'give', giv: 'give', gve: 'give', gie: 'give', gvie: 'give', geive: 'give',
  gime: 'give me', gimme: 'give me', giive: 'give',
  shwo: 'show', shw: 'show', sho: 'show', sohw: 'show', snd: 'send', sned: 'send',
  fnd: 'find', fidn: 'find', fiid: 'find', gt: 'get',
  tll: 'tell', tel: 'tell', tlle: 'tell',
  sujest: 'suggest', sugest: 'suggest', sujjest: 'suggest', sugges: 'suggest',
  reccomend: 'recommend', recomend: 'recommend', recommed: 'recommend',
  serch: 'search', seach: 'search', saerch: 'search', sarch: 'search', srch: 'search', serach: 'search',
  gogle: 'google', googl: 'google', googel: 'google', goggle: 'google',

  // Image words
  imge: 'image', imges: 'images', iamge: 'image', iamges: 'images', imege: 'image', imeges: 'images',
  imags: 'images', imag: 'image', imajes: 'images', imaje: 'image', img: 'image', imgs: 'images',
  phto: 'photo', phtos: 'photos', poto: 'photo', potos: 'photos', phoot: 'photo', phots: 'photos',
  pictr: 'picture', pictre: 'picture', pictuer: 'picture', picturs: 'pictures', pictrs: 'pictures',
  pictrue: 'picture', pictrues: 'pictures', pix: 'pics',
  walpaper: 'wallpaper', walpapers: 'wallpapers', wallpapr: 'wallpaper',

  // Research & academic words
  resarch: 'research', reasearch: 'research', reseaarch: 'research', rearch: 'research',
  reserch: 'research', reserach: 'research', resaerch: 'research', rsearch: 'research',
  papper: 'paper', pappers: 'papers', papr: 'paper', paprs: 'papers', paer: 'paper', pepar: 'paper',
  pepers: 'papers', artical: 'article', articel: 'article',

  // Weather & knowledge words
  wether: 'weather', wheather: 'weather', waether: 'weather', weathr: 'weather', wethr: 'weather',
  temprature: 'temperature', tempreture: 'temperature', temparature: 'temperature', tempratur: 'temperature',
  temp: 'temperature', forcast: 'forecast', forecst: 'forecast', rainng: 'raining',
  locaton: 'location', loaction: 'location', locatoin: 'location', locatons: 'locations', loactions: 'locations',
  heooro: 'horror', horor: 'horror', horro: 'horror', hororr: 'horror', horrer: 'horror',
  movi: 'movie', movis: 'movies', moive: 'movie', moives: 'movies', movei: 'movie', moveis: 'movies',
  flim: 'film', flims: 'films', filmograpy: 'filmography',
  sng: 'song', sngs: 'songs', albm: 'album', albms: 'albums',
  bok: 'book', boks: 'books', biograpy: 'biography', histry: 'history',
  poplation: 'population', populaton: 'population', captial: 'capital', capitl: 'capital',
  tody: 'today', tday: 'today', tommorow: 'tomorrow', tomorow: 'tomorrow',
  terr: 'tree', tere: 'tree', treee: 'tree', trree: 'tree',

  // Other commands & phrases
  mre: 'more', moore: 'more', moer: 'more', anothr: 'another', anoter: 'another',
  tast: 'task', tsk: 'task', nte: 'note', noot: 'note', jounral: 'journal', jornal: 'journal',
  rember: 'remember', remembr: 'remember', remmeber: 'remember',
  feelng: 'feeling', tierd: 'tired', tirde: 'tired', sterssed: 'stressed', stresed: 'stressed',
  heppy: 'happy', hapy: 'happy', exicted: 'excited', awsome: 'awesome', awesom: 'awesome',
};

// Bounded Damerau-Levenshtein command vocabulary (long/unambiguous intent keywords only)
const FUZZY_COMMAND_VOCAB = [
  'image', 'images', 'photo', 'photos', 'picture', 'pictures', 'wallpaper', 'wallpapers',
  'research', 'paper', 'papers', 'weather', 'temperature', 'forecast', 'humidity', 'raining',
  'search', 'google', 'suggest', 'recommend', 'location', 'locations', 'places',
  'movie', 'movies', 'filmography', 'biography', 'history', 'population', 'capital',
  'confirm', 'confirmed', 'cancel', 'nevermind', 'please', 'another', 'details', 'information',
  'remember', 'journal', 'feeling', 'stressed', 'exhausted', 'awesome', 'excited',
  'horror', 'comedy', 'thriller', 'romance', 'science', 'today', 'tomorrow',
  'thank', 'thanks', 'appreciate', 'hello', 'beautiful', 'bangladesh',
];

// Never fuzzily rewrite common real nouns / names that happen to be 4-6 letters
const PROTECTED_WORDS = new Set([
  'sadie', 'saide', 'sink', 'dhaka', 'tree', 'trees', 'free', 'bird', 'birds',
  'food', 'good', 'wood', 'book', 'books', 'look', 'cook', 'cool', 'dark', 'park',
  'part', 'star', 'girl', 'girls', 'boys', 'love', 'live', 'life', 'home', 'time',
  'name', 'game', 'same', 'some', 'more', 'most', 'best', 'good', 'work', 'news',
  'city', 'town', 'rain', 'wind', 'cold', 'warm', 'song', 'sing', 'king', 'ring',
  'list', 'last', 'next', 'fast', 'past', 'real', 'feel', 'help', 'tell', 'give',
  'show', 'send', 'find', 'want', 'need', 'have', 'here', 'from', 'with', 'about',
  'what', 'when', 'where', 'which', 'their', 'there', 'these', 'those', 'this', 'that',
  'your', 'mine', 'ours', 'them', 'they', 'been', 'will', 'would', 'could', 'should',
  'make', 'take', 'come', 'know', 'just', 'like', 'well', 'very', 'much', 'many',
  'pizza', 'apple', 'water', 'cat', 'dog', 'car', 'house', 'world', 'earth', 'moon',
]);

export function damerauLevenshtein(a, b) {
  const s1 = String(a || '');
  const s2 = String(b || '');
  const m = s1.length;
  const n = s2.length;
  if (m === 0) return n;
  if (n === 0) return m;

  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i += 1) dp[i][0] = i;
  for (let j = 0; j <= n; j += 1) dp[0][j] = j;

  for (let i = 1; i <= m; i += 1) {
    for (let j = 1; j <= n; j += 1) {
      const cost = s1[i - 1] === s2[j - 1] ? 0 : 1;
      let best = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && s1[i - 1] === s2[j - 2] && s1[i - 2] === s2[j - 1]) {
        best = Math.min(best, dp[i - 2][j - 2] + 1);
      }
      dp[i][j] = best;
    }
  }
  return dp[m][n];
}

function fuzzyCorrectToken(token) {
  const lower = token.toLowerCase();
  if (EXACT_TYPO_MAP[lower]) return EXACT_TYPO_MAP[lower];
  if (PROTECTED_WORDS.has(lower) || lower.length < 4 || /^\d+$/.test(lower)) {
    return token;
  }
  if (FUZZY_COMMAND_VOCAB.includes(lower)) return token;

  // Preserve capitalized proper names unless already in exact typo map
  const isCapitalized = /^[A-Z][a-z]+$/.test(token);
  if (isCapitalized) return token;

  const maxDist = lower.length >= 6 ? 2 : 1;
  let bestWord = null;
  let bestDist = Infinity;

  for (const candidate of FUZZY_COMMAND_VOCAB) {
    if (Math.abs(candidate.length - lower.length) > maxDist) continue;
    // First letter mismatch penalty check keeps short typos safe
    if (maxDist === 1 && candidate[0] !== lower[0] && candidate[1] !== lower[0]) continue;
    const dist = damerauLevenshtein(lower, candidate);
    if (dist <= maxDist && dist < bestDist) {
      bestDist = dist;
      bestWord = candidate;
    }
  }

  return bestWord || token;
}

/**
 * Normalize typos, Unicode numerals, and multilingual command words synchronously.
 */
export function normalizeUserIntentText(rawText) {
  let text = normalizeUnicodeDigits(String(rawText || '').trim());
  if (!text) return '';

  // Apply built-in multilingual phrase mappings
  for (const [pattern, replacement] of MULTILINGUAL_INTENT_REPLACEMENTS) {
    text = text.replace(pattern, replacement);
  }

  // Context-aware name cleanup where users accidentally call "Sadie Sink" "saide sink"
  text = text.replace(/\bsaide\s+sink\b/gi, 'sadie sink');
  text = text.replace(/\bsadie\s+sinnk\b/gi, 'sadie sink');

  // Tokenize preserving punctuation spacing cleanly
  const tokens = text.split(/\s+/).filter(Boolean);
  const corrected = tokens.map((tok) => {
    const match = tok.match(/^([^a-zA-Z0-9]*)(.*?)([^a-zA-Z0-9]*)$/);
    if (!match) return tok;
    const [, lead, core, trail] = match;
    if (!core || /[^\x00-\x7F]/.test(core)) return tok;

    // Convert English number words in quantity phrases ("five images", "ten papers")
    const fixedCore = fuzzyCorrectToken(core);
    return `${lead}${fixedCore}${trail}`;
  });

  // Also expand "give me a/five/ten ..." when number words precede domain nouns
  let result = corrected.join(' ').replace(/\s+/g, ' ').trim();
  result = result.replace(
    /\b(one|two|three|four|five|six|seven|eight|nine|ten)\s+(?=(?:more|another|next|images?|photos?|pictures?|pics?|wallpapers?|locations?|places?|movies?|films?|songs?|books?|papers?|best|top|horror|comedy))/gi,
    (m) => `${NUMBER_WORD_MAP[m.toLowerCase()] || m} `
  );

  return result;
}

export function detectScriptLanguage(rawText) {
  const text = String(rawText || '').trim();
  if (!text) return 'en';

  if (/[\u0980-\u09FF]/.test(text)) return 'bn'; // Bengali
  if (/[\u0900-\u097F]/.test(text)) return 'hi'; // Hindi / Devanagari
  if (/[\u0600-\u06FF]/.test(text)) return 'ar'; // Arabic / Urdu / Persian
  if (/[\u3040-\u30FF]/.test(text)) return 'ja'; // Japanese Kana
  if (/[\uAC00-\uD7AF]/.test(text)) return 'ko'; // Korean Hangul
  if (/[\u4E00-\u9FFF]/.test(text)) return 'zh-CN'; // Chinese Han
  if (/[\u0400-\u04FF]/.test(text)) return 'ru'; // Cyrillic
  if (/[\u0E00-\u0E7F]/.test(text)) return 'th'; // Thai

  // Check clear Latin-script non-English phrases (Spanish, French, German, Portuguese, Turkish, Banglish)
  if (/[ñáéíóúü¿¡]|^(?:hola|dame|clima|fotos?|im[aá]genes|buenos|gracias|qu[eé]\s+es)\b/i.test(text)) return 'es';
  if (/[çàâêîôû]|^(?:bonjour|salut|donne-moi|m[eé]t[eé]o|merci|comment\s+vas)/i.test(text)) return 'fr';
  if (/[äöüß]|^(?:hallo|guten|wetter|bilder|danke|wie\s+geht)/i.test(text)) return 'de';
  if (/[ãõ]|^(?:ol[aá]|obrigad[oa]|previs[aã]o|imagens)\b/i.test(text)) return 'pt';
  if (/[ğşçıİ]|^(?:merhaba|te[sş]ekk[uü]r|hava\s+durumu|resimler)\b/i.test(text)) return 'tr';
  if (/\b(?:amake|amk|kemon\s+acho|abhawa|abohawa|chobi|chhobi|gacher|dekhao|rasta|bhalo|tumi)\b/i.test(text)) return 'bn';
  if (/\b(?:mujhe|kaise\s+ho|mausam|tasveer|dhanyavaad|aap|dikhao)\b/i.test(text)) return 'hi';

  return 'en';
}

export async function translateText(text, targetLang = 'en', sourceLang = 'auto', timeoutMs = 3500) {
  const input = String(text || '').trim();
  if (!input) return { text: '', detectedLang: sourceLang === 'auto' ? 'en' : sourceLang, translated: false };
  if (targetLang === sourceLang && sourceLang !== 'auto') {
    return { text: input, detectedLang: sourceLang, translated: false };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const url =
      `https://translate.googleapis.com/translate_a/single?client=gtx` +
      `&sl=${encodeURIComponent(sourceLang)}&tl=${encodeURIComponent(targetLang)}` +
      `&dt=t&q=${encodeURIComponent(input)}`;
    const resp = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'ViewLikeHumanAssistant/1.0' },
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = await resp.json();
    const translated = Array.isArray(data?.[0])
      ? data[0].map((seg) => seg?.[0] || '').join('').trim()
      : '';
    const detectedLang = typeof data?.[2] === 'string' && data[2] ? data[2] : sourceLang;
    if (!translated) {
      return { text: input, detectedLang, translated: false };
    }
    return { text: translated, detectedLang, translated: true };
  } catch {
    return { text: input, detectedLang: detectScriptLanguage(input), translated: false };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Full async understanding pipeline for user chat input:
 *  - Normalizes Unicode numerals
 *  - Detects language; if non-English, translates to English (live with offline fallback)
 *  - Applies fuzzy spell correction on intent & typos
 */
export async function understandUserInput(rawText, { useNetwork = process.env.VIEWLIKE_OFFLINE !== '1' } = {}) {
  const original = String(rawText || '').trim();
  const digitNormalized = normalizeUnicodeDigits(original);
  const guessedLang = detectScriptLanguage(digitNormalized);
  const hasNonAscii = /[^\x00-\x7F]/.test(digitNormalized);

  let workingText = digitNormalized;
  let detectedLang = guessedLang;

  // Call live auto-translate for native non-ASCII scripts or accented/Latin foreign languages,
  // while letting our specialized Romanized Banglish/Hinglish normalizer decode ASCII Banglish/Hinglish directly.
  const shouldTranslateLive = hasNonAscii || (guessedLang !== 'en' && guessedLang !== 'bn' && guessedLang !== 'hi');
  if (useNetwork && shouldTranslateLive) {
    const tr = await translateText(digitNormalized, 'en', 'auto');
    if (tr.translated && tr.text) {
      workingText = tr.text;
      if (tr.detectedLang && tr.detectedLang !== 'auto') {
        detectedLang = tr.detectedLang;
      }
    }
  }

  const normalizedEnglish = normalizeUserIntentText(workingText);
  return {
    original,
    detectedLang,
    normalizedText: normalizedEnglish || digitNormalized,
  };
}

export async function localizeReplyText(replyText, targetLang, { useNetwork = process.env.VIEWLIKE_OFFLINE !== '1' } = {}) {
  const text = String(replyText || '').trim();
  if (!text || !targetLang || targetLang === 'en' || !useNetwork) {
    return text;
  }
  const res = await translateText(text, targetLang, 'en');
  return res.translated && res.text ? res.text : text;
}
