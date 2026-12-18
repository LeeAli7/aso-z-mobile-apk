import assert from "node:assert/strict";
import { normalizeForSpeech, speakableText } from "./speechText.ts";

// Числа, единицы и паузы.
assert.equal(normalizeForSpeech("12 пм, энергия 5 эВ."), "двенадцать пикоме́тров, эне́ргия пять электронво́льт.");
assert.equal(normalizeForSpeech("Скорость 3,5 км/ч."), "Ско́рость три целых пять десятых киломе́тра в час.");
assert.equal(normalizeForSpeech("5% и 1% и 2%"), "пять проце́нтов и один проце́нт и два проце́нта");
assert.equal(normalizeForSpeech("-5 °C"), "минус пять гра́дусов Це́льсия");
assert.equal(normalizeForSpeech("1 000 000"), "один миллион");
assert.equal(normalizeForSpeech("2,5"), "две целых пять десятых");
assert.equal(normalizeForSpeech("-2,5"), "минус две целых пять десятых");
assert.equal(normalizeForSpeech("0,5"), "ноль целых пять десятых");
assert.equal(normalizeForSpeech("1.05"), "одна целая пять сотых");

// Даты/версии и годы не ломаем.
assert.equal(normalizeForSpeech("12.05.2026"), "12.05.2026");
assert.equal(normalizeForSpeech("В 2026 году"), "В 2026 году");

// Сокращения, скобки, тире, перенос строки.
assert.equal(
  normalizeForSpeech("т.е. это тест; далее (пример) — конец\nновая строка"),
  "то есть это тест. далее, пример, конец. новая строка",
);

// Ударения (частые слова; U+0301 ставится после гласной).
assert.equal(normalizeForSpeech("замок, договор, звонит, красивее"), "замок, догово́р, звони́т, краси́вее");

// Markdown чистится до нормализации.
assert.equal(speakableText("**Ответ:** 5 эВ и `код`"), "Ответ: пять электронво́льт и код");
console.log("ok: speechText");
