// The page loads one selected clip on demand. The offline build packs the same list.
export const examples = {
  en: {
    title: 'White Nights', file: 'example-en.opus', bytes: 2487574,
    reference:'example-en.wer.json', referenceBytes:58163,
    referenceHash:'1b132c29af994b9063d9c21fb806bf7da129112b0455550219d1e7f5883c5449',
    source: 'https://librivox.org/white-nights-other-stories-by-fyodor-dostoyevsky/'
  },
  ru: {
    title: 'Белые ночи', file: 'example.opus', bytes: 2432266,
    reference:'example.wer.json', referenceBytes:87711,
    referenceHash:'ac615f350c686a6c3840f49bd7baf22dca9c6da66c2f3b964c5ae50df1b2c769',
    source: 'https://librivox.org/557'
  }
};
