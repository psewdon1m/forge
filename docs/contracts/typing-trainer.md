# Typing Trainer

Typing Trainer is a Space node. The project stores the selected categories, languages, letter cases, custom text, optional time limit in minutes, sound preference and latest completed result in the node payload. A copy starts with the same exercise settings and an empty result. The in-progress run stays in the open Plain. Logs records project writes as **Save Typing Trainer** and omits practice contents and result values.

## Suggested text

Forge shuffles enabled categories and the chosen language and case combinations independently. Letters, words, phrases and sentences use the chosen Russian and English alphabets and case. Sentence punctuation stays part of the sentence. Standalone punctuation, digits and special symbols work with any language and case selection. Forge displays one scrolling line next to the settings. Hide Practice settings to center the exercise across the window. It prepares new text locally until the user finishes or the selected time expires. Timed mode accepts 1–60 minutes and counts active typing time. Older settings open in Endless mode.

## Text sources

The bundled corpus contains 55 English and 49 Russian sentences selected from the Common Voice Sentence Collector at revision 14828443520e18e8ee78f6ad09a48c9968feae80. The selection keeps short passages, normalizes typable punctuation and drops duplicates. Word and phrase lists come from the same selected sentences.

[Common Voice sentence contribution guidelines and CC0 terms](https://common-voice.github.io/common-voice-docs/en/contribute/guidelines/sentences/) · [English source](https://github.com/common-voice/common-voice/blob/14828443520e18e8ee78f6ad09a48c9968feae80/server/data/en/sentence-collector.txt) · [Russian source](https://github.com/common-voice/common-voice/blob/14828443520e18e8ee78f6ad09a48c9968feae80/server/data/ru/sentence-collector.txt)

Custom text is a fixed passage. Timed and Endless options are available for Suggested text.

## Results

The timer starts on the first character and counts active time. Accuracy divides correct typing attempts by all attempts. Corrections remove the prior character from the passage and preserve its recorded attempt. Speed uses the number of correct characters in the passage per minute, including spaces. Five characters count as one word. The speed estimate uses a minimum interval of one second.
