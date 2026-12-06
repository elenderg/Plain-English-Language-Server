/*
To pluralize a string: \ nouns only
  If the string is "alumnus",
    Put "alumni" into the string;
    Exit.
  If the string is "auto",
    Put "autos" into the string;
    Exit.
  If the string is "cello",
    Put "cellos" into the string;
    Exit.
  If the string is "dwarf",
    Put "dwarfs" into the string;
    Exit.
  If the string is "foot",
    Put "feet" into the string;
    Exit.
  If the string is "genus",
    Put "genera" into the string;
    Exit.
  If the string is "goose",
    Put "geese" into the string;
    Exit.
  If the string is "hippo",
    Put "hippos" into the string;
    Exit.
  If the string is "louse",
    Put "lice" into the string;
    Exit.
  If the string is "memo",
    Put "memos" into the string;
    Exit.
  If the string is "mouse",
    Put "mice" into the string;
    Exit.
  If the string is "ox",
    Put "oxen" into the string;
    Exit.
  If the string is "phenomenon",
    Put "phenomena" into the string;
    Exit.
  If the string is "photo",
    Put "photos" into the string;
    Exit.
  If the string is "phylum",
    Put "phyla" into the string;
    Exit.
  If the string is "piano",
    Put "pianos" into the string;
    Exit.
  If the string is "pimento",
    Put "pimentos" into the string;
    Exit.
  If the string is "pro",
    Put "pros" into the string;
    Exit.
  If the string is "proof",
    Put "proofs" into the string;
    Exit.
  If the string is "radius",
    Put "radii" into the string;
    Exit.
  If the string is "rhinoceros",
    Put "rhinoceri" into the string;
    Exit.
  If the string is "roof",
    Put "roofs" into the string;
    Exit.
  If the string is "solo",
    Put "solos" into the string;
    Exit.
  If the string is "soprano",
    Put "sopranos" into the string;
    Exit.
  If the string is "staff",
    Put "staffs" into the string;
    Exit.
  If the string is "tooth",
    Put "teeth" into the string;
    Exit.
  If the string is "torus",
    Put "tori" into the string;
    Exit.
  If the string is "turf",
    Put "turfs" into the string;
    Exit.
  If the string is "virus",
    Put "viruses" into the string;
    Exit.
  If the string ends with "sh",
    Append "es" to the string;
    Exit.
  If the string ends with "ch",
    Append "es" to the string;
    Exit.
  If the string ends with "man",
    Remove the last two bytes from the string;
    Append "en" to the string;
    Exit.
  If the string ends with "child",
    Append "ren" to the string;
    Exit.
  If the string ends with "ex",
    Remove the last two bytes from the string;
    Append "ices" to the string;
    Exit. \ or add ES
  If the string ends with "fe",
    Remove the last two bytes from the string;
    Append "ves" to the string;
    Exit.
  If the string ends with "is",
    Remove the last two bytes from the string;
    Append "es" to the string;
    Exit.
  If the string ends with "ix",
    Remove the last two bytes from the string;
    Append "ices" to the string;
    Exit. \ or add ES
  If the string ends with "ma",
    Append "ta" to the string;
    Exit. \ or add S
  If the string ends with any consonant and "y",
    Remove the last byte from the string;
    Append "ies" to the string;
    Exit.
  If the string ends with any vowel and "o",
    Append "s" to the string;
    Exit.
  If the string ends with any vowel and "y",
    Append "s" to the string;
    Exit.
  If the string ends with "f",
    Remove the last byte from the string;
    Append "ves" to the string;
    Exit.
  If the string ends with "s",
    Append "es" to the string;
    Exit.
  If the string ends with "x",
    Append "es" to the string;
    Exit.
  If the string ends with "z",
    Append "es" to the string;
    Exit.
  Append "s" to the string.
*/
const InvariantWords = new Set([
  'muito',
  'pouco',
  'mais',
  'menos',
  'bastante',
  'quase',
  'demais',
  'bem',
  'deveras',
]);

export default function pluralize(word: string): string {
  if (!word) {
    return word;
  }
  const lowerWord = word.toLowerCase();
  if (InvariantWords.has(lowerWord)) {
    return lowerWord;
  }
  if (lowerWord.endsWith('sh')) {
    return lowerWord + 'es';
  }
  if (lowerWord.endsWith('ch')) {
    return lowerWord + 'es';
  }
  if (lowerWord.endsWith('man')) {
    return lowerWord.slice(0, -2) + 'en';
  }
  if (lowerWord.endsWith('child')) {
    return lowerWord + 'en';
  }
  if (lowerWord.endsWith('ex')) {
    return lowerWord.slice(0, -2) + 'ices';
    // or add ES
  }
  if (lowerWord.endsWith('fe')) {
    return lowerWord.slice(0, -2) + 'ves';
  }
  if (lowerWord.endsWith('is')) {
    return lowerWord.slice(0, -2) + 'es';
  }
  if (lowerWord.endsWith('ix')) {
    return lowerWord.slice(0, -2) + 'ices';
    // or add ES
  }
  if (lowerWord.endsWith('ma')) {
    return lowerWord + 'ta';
    // or add S
  }
  return lowerWord + 's'; // pai -> pais
}

function pluralizeAo(word: string): string {
  switch (word) {
   
    case 'alemão':
    case 'capitão':
    case 'pão':
      {
        return word.slice(0, -1) + 'es';
      }
    case 'anão':
    case 'charlatão': /* O plural de charlatão pode ser charlatães ou charlatões. Estas duas formas estão corretas, mas a palavra charlatões é a mais usada pelos falantes.*/
    case 'estação':
    case 'guardião':
    case 'leão':
    case 'limão':
    case 'opinião':
    case 'questão':
    case 'verão':
    case 'vulcão':
      {
        return word.slice(0, -2) + 'ões';
      }
  }
  const subtext = word.slice(0, -2);
  /*
    case 'bênção':
    case 'cidadão':
    case 'corrimão':
    case 'cristão':
    case 'irmão':
    case 'mão':
    case 'órgão':
    case 'sótão':
    case 'refrão':
      {
        return word + 's';
      }
  */
  if (hasAccentedVowel(subtext)) { /* contempla  os casos acima, bem como ancião, vilão que tem 2 plurais possíveis */
    return word + 's';
  }
  return word.slice(0, -2) + 'ões';
}

function hasAccentedVowel(word: string): boolean {
  for (let i = word.length - 1; i >= 0; i--) {
    const char = word[i];
    if ('áéíóúâêôãõà'.includes(char)) {
      return true;
    }
  }
  return false;
}

function pluralizeL(word: string): string {
  if (word === 'mal') {
    return 'males';
  }
  if (word === 'pixel') {
    return 'pixels';
  }
  if (word.endsWith('al')) { // já contempla 'aval'
    return word.slice(0, -1) + 'is';
  }
  if (word.endsWith('el')) {
    const subtext = word.slice(0, -2);
    if (hasAccentedVowel(subtext)) {
      return word.slice(0, -1) + 'is';
    }
    return word.slice(0, -2) + 'éis';  // contempla o plural de mel, papel, anel
  }
  if (word.endsWith('il')) {
    const subtext = word.slice(0, -2);
    if (hasAccentedVowel(subtext)) { // exemplo: fóssil -> fósseis. projétil -> projéteis, réptil -> répteis
      return word.slice(0, -2) + 'eis';
    }
    return word.slice(0, -1) + 's'; // exemplo: barril -> barris. fuzil -> fuzis. funil -> funis
  }
  if (word.endsWith('ol')) {
    const subtext = word.slice(0, -2);
    if (hasAccentedVowel(subtext)) {
      return word.slice(0, -1) + 'is'; // exemplo: álcool -> álcoois
    }
    return word.slice(0, -2) + 'óis'; // exemplo: farol -> faróis
  }
  if (word.endsWith('ul')) {
    if (word === 'cônsul') { // plural de consul
      return 'cônsules';
    }
    return word.slice(0, -1) + 'is'; // azul -> azuis
  }
  return word + 's';
}
function pluralizeM(word: string): string {
  return word.slice(0, -1) + 'ns'; // já contempla  o plural de 'item', 'homem', 'jovem', 'álbum' etc
}

function pluralizeN(word: string): string {
  switch (word) {
    case 'espécimen': {
      return 'espécimes';
    }
    case 'hífen': {
      return 'hífenes';
    }
    case 'abdômen': {
      return 'abdômenes';
    }
  }
  return word + 'es';
}


function pluralizeR(word: string): string {
  switch (word) {
    case 'caráter': {
      return 'caracteres';
    }
    case 'júnior': {
      return 'juniores';
    }
    case 'sênior': {
      return 'seniores';
    }
    case 'fecho-éclair': {
      return 'fechos-éclair';
    }
    case 'ecler': {
      return word;
    }
  }
  return word + 'es';
}

function pluralizeS(word: string): string {
  if (
    word === 'ônibus' ||
    word === 'vírus' ||
    word === 'ânus' ||
    word === 'cais' ||
    word === 'arrais' ||
    word === 'atlas' ||
    word === 'lápis' ||
    word === 'ônus'
  ) {
    return word;
  }
  if (
    word.endsWith('as') ||
    word.endsWith('es') ||
    word.endsWith('os')
  ) {
    return word + 'es';
  }
  if (word.endsWith('ás') ||
    word.endsWith('âs')) {
    return word.slice(0, -2) + 'ases';
  }
  if (word.endsWith('és') ||
    word.endsWith('ês')) {
    return word.slice(0, -2) + 'eses';
  }
  if (word.endsWith('ís')) {
    return pluralizeIS(word);    
  }
  if (word.endsWith('ós') ||
    word.endsWith('ôs')) {
    return word.slice(0, -2) + 'oses';
  }
  if (word.endsWith('ús')) {
    return word.slice(0, -2) + 'uses';
  }
  return word + 'es'; 
}

function pluralizeIS(word: string): string {
  if (word == 'lápis' || word ==  'íris' ||  word == 'oásis') {
    return word;
  }
  if(hasAccentedVowel(word)){
    return word.slice(0, -2) + 'es'; // país -> países
  }
  return word + 'es'; //

}

function pluralizeX(word: string): string {
  if (word === 'px') {
    return 'pxs';
  }
  if (word === 'fax') {
    return 'faxes';
  }
  if (word === 'córtex') {
    return 'córtices';
  }
  if (word === 'cérvix') {
    return 'cérvices';
  }
  return word;
}


function pluralizeZ(word: string): string {
  if (word === 'juiz') {
    return 'juízes'; // recebe o acento por conta do hiato
  }
  if (word === 'raiz') {
    return 'raízes'; // recebe o acento por conta do hiato
  }
  return word + 'es'; // atriz, nariz, giz, perdiz, chafaris, cicatriz
}
