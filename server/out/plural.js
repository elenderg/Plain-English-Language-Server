"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.default = pluralize;
function pluralize(word) {
    if (!word) {
        return word;
    }
    const lowerWord = word.toLowerCase();
    if (lowerWord === 'alumnus') {
        return 'alumni';
    }
    if (lowerWord === 'auto') {
        return 'autos';
    }
    if (lowerWord === 'cello') {
        return 'cellos';
    }
    if (lowerWord === 'dwarf') {
        return 'dwarfs';
    }
    if (lowerWord === 'foot') {
        return 'feet';
    }
    if (lowerWord === 'genus') {
        return 'genera';
    }
    if (lowerWord === 'goose') {
        return 'geese';
    }
    if (lowerWord === 'hippo') {
        return 'hippos';
    } /*
    if(lowerWord === 'human'){
      return 'humans';
    }*/
    if (lowerWord === 'louse') {
        return 'lice';
    }
    if (lowerWord === 'memo') {
        return 'memos';
    }
    if (lowerWord === 'mouse') {
        return 'mice';
    }
    if (lowerWord === 'ox') {
        return 'oxen';
    }
    if (lowerWord === 'phenomenon') {
        return 'phenomena';
    }
    if (lowerWord === 'photo') {
        return 'photos';
    }
    if (lowerWord === 'phylum') {
        return 'phyla';
    }
    if (lowerWord === 'piano') {
        return 'pianos';
    }
    if (lowerWord === 'pimento') {
        return 'pimentos';
    }
    if (lowerWord === 'pro') {
        return 'pros';
    }
    if (lowerWord === 'proof') {
        return 'proofs';
    }
    if (lowerWord === 'radius') {
        return 'radii';
    }
    if (lowerWord === 'rhinoceros') {
        return 'rhinoceri';
    }
    if (lowerWord === 'roof') {
        return 'roofs';
    }
    if (lowerWord === 'solo') {
        return 'solos';
    }
    if (lowerWord === 'soprano') {
        return 'sopranos';
    }
    if (lowerWord === 'staff') {
        return 'staffs';
    }
    if (lowerWord === 'tooth') {
        return 'teeth';
    }
    if (lowerWord === 'torus') {
        return 'tori';
    }
    if (lowerWord === 'turf') {
        return 'turfs';
    }
    if (lowerWord === 'virus') {
        return 'viruses';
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
    if (endsWithConsonant(lowerWord) && endsWithY(lowerWord)) {
        return lowerWord.slice(0, -1) + 'ies';
    }
    if (endsWithVowel(lowerWord) && lowerWord.endsWith('o')) {
        return lowerWord + 's';
    }
    if (endsWithVowel(lowerWord) && endsWithY(lowerWord)) {
        return lowerWord + 's';
    }
    if (lowerWord.endsWith('f')) {
        return lowerWord + 's';
    }
    if (lowerWord.endsWith('s')) {
        return lowerWord + 'es';
    }
    if (lowerWord.endsWith('x')) {
        return lowerWord + 'es';
    }
    if (lowerWord.endsWith('z')) {
        return lowerWord + 'es';
    }
    return lowerWord + 's';
}
function endsWithVowel(word) {
    const vowels = ['a', 'e', 'i', 'o', 'u'];
    return vowels.includes(word[word.length - 1].toLowerCase());
}
function endsWithConsonant(word) {
    const consonants = [
        'b', 'c', 'd', 'f', 'g', 'h', 'j', 'k', 'l', 'm',
        'n', 'p', 'q', 'r', 's', 't', 'v', 'w', 'x', 'y', 'z'
    ];
    return consonants.includes(word[word.length - 1].toLowerCase());
}
function endsWithY(word) {
    return word[word.length - 1].toLowerCase() === 'y';
}
//# sourceMappingURL=plural.js.map