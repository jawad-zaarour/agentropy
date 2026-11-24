//! Finding things by what the user has typed so far.
//!
//! One engine for every list that is searched by name: the catalog of
//! skills, subagents, hooks and plugins today, whatever another tool offers
//! tomorrow. It knows nothing about where the things come from. A caller adds
//! each thing with three kinds of words and asks for the ones that match:
//!
//! - its **names** (the name and the slug): what a search is usually for;
//! - its **labels** (category, author, tags, marketplace): what it is filed under;
//! - its **text** (the description): what it says about itself.
//!
//! # What matches
//!
//! The query is cut into words, and **every** word has to be found in the
//! thing, in any order: `review code` finds `code-review`. A word is found
//! when it is, from best to worst:
//!
//! 1. a whole word (`react` in `react-patterns`);
//! 2. the start of a word, because the user may still be typing (`reac`);
//! 3. the end or the middle of a word that is written together (`boot` in
//!    `springboot`), in names and labels only;
//! 4. a word with a slip of the finger (`pyhton`, `kubernets`), in names and
//!    labels only, and only for words long enough that one slip is unlikely
//!    to turn them into another word.
//!
//! Names written together or apart are the same name: `springboot`,
//! `spring boot`, `spring-boot` and `SpringBoot` all find each other.
//!
//! # What comes first
//!
//! A match in the name counts most, then a label, then the text. The better
//! the kind of match, the more it counts. A name that is exactly the query
//! comes first; among equals, the more installed thing comes first. How much
//! a thing is installed never lifts a worse match over a better one: it is
//! worth less than the step from one kind of match to the next.
//!
//! # Cost
//!
//! The words of each thing are cut once, when it is added. A search walks
//! every thing once and compares a handful of short words, so a few thousand
//! things are searched in well under a frame, and nothing is fetched while
//! the user types.

/// A query is what a person types: a few words. More than this is cut off.
const MAX_QUERY_WORDS: usize = 8;
const MAX_WORD_CHARS: usize = 40;
/// The text of a thing is its description: its first words say what it is.
const MAX_TEXT_WORDS: usize = 80;

const NAME: f64 = 1.0;
const LABEL: f64 = 0.55;
const TEXT: f64 = 0.3;

/// Words that are the start of another word and mean something else. Typed
/// in full they do not find the longer word; one letter more and they do.
const NOT_THE_START_OF: &[(&str, &str)] = &[("java", "javascript")];

/// Where a word of a thing stands.
#[derive(Clone, Copy, PartialEq)]
enum Place {
    Name,
    Label,
    Text,
}

struct Entry {
    names: Vec<String>,
    /// The names written together: `spring-boot` is also `springboot`.
    joined: String,
    labels: Vec<String>,
    text: Vec<String>,
    popularity: u64,
}

/// One thing that matched, by the position it was added at.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Hit {
    pub index: usize,
    pub score: f64,
}

/// Things prepared for searching.
#[derive(Default)]
pub struct Index {
    entries: Vec<Entry>,
}

impl Index {
    pub fn with_capacity(count: usize) -> Index {
        Index {
            entries: Vec::with_capacity(count),
        }
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// Add a thing. `popularity` is how many use it (installs, stars): it
    /// decides between things that match equally well.
    pub fn add(&mut self, names: &[&str], labels: &[&str], text: &str, popularity: u64) {
        let names = distinct_words(names.iter().copied(), usize::MAX);
        let joined = names.concat();
        self.entries.push(Entry {
            names,
            joined,
            labels: distinct_words(labels.iter().copied(), usize::MAX),
            text: distinct_words(std::iter::once(text), MAX_TEXT_WORDS),
            popularity,
        });
    }

    /// The things that match `query`, best first. Things that match equally
    /// well keep the order they were added in. An empty query matches nothing.
    pub fn search(&self, query: &str) -> Vec<Hit> {
        let query = Query::parse(query);
        if query.words.is_empty() {
            return Vec::new();
        }
        let mut hits: Vec<Hit> = self
            .entries
            .iter()
            .enumerate()
            .filter_map(|(index, entry)| {
                let score = query.score(entry);
                (score > 0.0).then_some(Hit { index, score })
            })
            .collect();
        hits.sort_by(|a, b| {
            b.score
                .partial_cmp(&a.score)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then(a.index.cmp(&b.index))
        });
        hits
    }
}

struct Query {
    words: Vec<String>,
    /// All the words written together.
    joined: String,
    /// The last word may still be growing: the text does not end in a space.
    open: bool,
}

impl Query {
    fn parse(text: &str) -> Query {
        let mut words = tokenize(text);
        words.truncate(MAX_QUERY_WORDS);
        for word in &mut words {
            if word.chars().count() > MAX_WORD_CHARS {
                *word = word.chars().take(MAX_WORD_CHARS).collect();
            }
        }
        let open = text.chars().last().is_some_and(|c| !c.is_whitespace());
        Query {
            joined: words.concat(),
            words,
            open,
        }
    }

    /// How well a thing matches: zero when one of the words is not found.
    fn score(&self, entry: &Entry) -> f64 {
        let last = self.words.len() - 1;
        let mut total = 0.0;
        let mut in_name = 0usize;
        for (position, word) in self.words.iter().enumerate() {
            let growing = self.open && position == last;
            let name = best_in(&entry.names, word, Place::Name, growing)
                .max(joined_grade(entry, word, growing));
            let label = best_in(&entry.labels, word, Place::Label, growing);
            let text = best_in(&entry.text, word, Place::Text, growing);
            let found = (name * NAME).max(label * LABEL).max(text * TEXT);
            if found <= 0.0 {
                return 0.0;
            }
            if name >= 0.7 {
                in_name += 1;
            }
            total += found;
        }

        // The whole query is the name, or the start of it.
        if entry.joined == self.joined {
            total += 2.0;
        } else if self.joined.chars().count() >= 2 && entry.joined.starts_with(&self.joined) {
            total += 0.6;
        }
        // Every word in the name: this is a search for that thing.
        if in_name == self.words.len() {
            total += 0.35 * self.words.len() as f64;
        }
        // A short name that is mostly the query beats a long one that holds it.
        let name_words = entry.names.len().clamp(1, 6) as f64;
        total += 0.25 * (in_name as f64 / name_words).min(1.0);
        total + popularity_bonus(entry.popularity)
    }
}

/// Worth less than the step between two kinds of match, so it only decides
/// between things that match equally well.
fn popularity_bonus(popularity: u64) -> f64 {
    (((popularity as f64) + 1.0).log10() * 0.05).min(0.3)
}

fn best_in(words: &[String], query: &str, place: Place, growing: bool) -> f64 {
    let mut best = 0.0f64;
    for word in words {
        let grade = grade(word, query, place, growing);
        if grade >= 1.0 {
            return 1.0;
        }
        best = best.max(grade);
    }
    best
}

/// A name of several words is also one word: `spring-boot` answers to
/// `springboot`, and to `springb` while it is typed.
fn joined_grade(entry: &Entry, query: &str, growing: bool) -> f64 {
    if entry.names.len() < 2 || entry.names.iter().any(|name| name == &entry.joined) {
        return 0.0;
    }
    let length = query.chars().count();
    if entry.joined == query {
        0.95
    } else if length >= 3
        && entry.joined.starts_with(query)
        && !means_something_else(query, &entry.joined)
    {
        if growing || length >= 4 { 0.8 } else { 0.0 }
    } else {
        0.0
    }
}

fn means_something_else(query: &str, word: &str) -> bool {
    NOT_THE_START_OF
        .iter()
        .any(|(short, long)| query == *short && word.starts_with(long))
}

/// How well one word of a thing answers one word of the query, from 0 to 1.
fn grade(word: &str, query: &str, place: Place, growing: bool) -> f64 {
    if word == query {
        return 1.0;
    }
    if means_something_else(query, word) {
        return 0.0;
    }
    let query_len = query.chars().count();
    let word_len = word.chars().count();

    // The start of a word. A word that is still being typed may be short; a
    // finished one has to say more before it stands for a longer word.
    let shortest = match (place, growing) {
        (Place::Name, true) => 1,
        (Place::Label | Place::Text, true) => 2,
        (Place::Name | Place::Label, false) => 3,
        (Place::Text, false) => 4,
    };
    if query_len >= shortest && word_len > query_len && word.starts_with(query) {
        return 0.72 + 0.23 * (query_len as f64 / word_len as f64);
    }
    if place == Place::Text {
        return 0.0;
    }

    // Written together: the end of a word, or its middle.
    if query_len >= 3 && word_len >= query_len + 2 && word.ends_with(query) {
        return 0.5;
    }
    if query_len >= 4 && word_len > query_len && word.contains(query) {
        return 0.38;
    }

    // A slip of the finger. Short words are left alone: one letter turns
    // `rust` into `just`, `node` into `code`, `test` into `text`.
    if query_len >= 5 {
        let allowed = if query_len >= 9 { 2 } else { 1 };
        if let Some(slips) = slips_between(query, word, allowed) {
            return if slips <= 1 { 0.62 } else { 0.5 };
        }
        // The same while the word is still being typed: the start of a
        // longer word with one slip in it. The slip may be a letter too many
        // or one too few, so the start is tried a letter shorter and longer.
        if word_len > query_len {
            let letters: Vec<char> = word.chars().collect();
            for length in [query_len, query_len + 1, query_len - 1] {
                if length < word_len {
                    let start: String = letters[..length].iter().collect();
                    if slips_between(query, &start, 1).is_some() {
                        return 0.42;
                    }
                }
            }
        }
    }
    0.0
}

/// How many slips of the finger turn one word into the other, when no more
/// than `allowed`: a letter too many, one too few, a wrong one, or two that
/// changed places.
fn slips_between(a: &str, b: &str, allowed: usize) -> Option<usize> {
    const LONGEST: usize = 48;
    let a: Vec<char> = a.chars().collect();
    let b: Vec<char> = b.chars().collect();
    if a.len().abs_diff(b.len()) > allowed || a.len() > LONGEST || b.len() > LONGEST {
        return None;
    }
    if a == b {
        return Some(0);
    }
    // Three rows are enough: the one being filled and the two before it.
    let width = b.len() + 1;
    let mut before_last = vec![0usize; width];
    let mut last: Vec<usize> = (0..width).collect();
    let mut row = vec![0usize; width];
    for i in 1..=a.len() {
        row[0] = i;
        let mut smallest = row[0];
        for j in 1..=b.len() {
            let cost = usize::from(a[i - 1] != b[j - 1]);
            let mut value = (last[j] + 1).min(row[j - 1] + 1).min(last[j - 1] + cost);
            if i > 1 && j > 1 && a[i - 1] == b[j - 2] && a[i - 2] == b[j - 1] {
                value = value.min(before_last[j - 2] + 1);
            }
            row[j] = value;
            smallest = smallest.min(value);
        }
        if smallest > allowed {
            return None;
        }
        std::mem::swap(&mut before_last, &mut last);
        std::mem::swap(&mut last, &mut row);
    }
    let slips = last[b.len()];
    (slips <= allowed).then_some(slips)
}

fn distinct_words<'a>(texts: impl Iterator<Item = &'a str>, most: usize) -> Vec<String> {
    let mut words: Vec<String> = Vec::new();
    for text in texts {
        for word in tokenize(text) {
            if words.len() >= most {
                return words;
            }
            if !words.contains(&word) {
                words.push(word);
            }
        }
    }
    words
}

/// Cut a text into the words it is searched by: lower case, split at
/// anything that is not a letter or a digit. `c++` and `c#` stay whole.
///
/// A capital inside a word does not split it. Most such words are names
/// that are one word to the person typing them: `JavaScript`, `TypeScript`,
/// `GitHub`, `PostgreSQL`. Cut at the capital, `JavaScript` would answer to
/// `java`. A name written `SpringBoot` is still found by `spring` (its
/// start) and by `boot` (its end).
pub fn tokenize(text: &str) -> Vec<String> {
    let mut words = Vec::new();
    let mut word = String::new();
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        let sign = (c == '+' || c == '#')
            && !word.is_empty()
            && chars.peek().is_none_or(|next| !next.is_alphanumeric());
        if c.is_alphanumeric() || sign {
            word.extend(c.to_lowercase());
        } else if !word.is_empty() {
            words.push(std::mem::take(&mut word));
        }
    }
    if !word.is_empty() {
        words.push(word);
    }
    words
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A small catalog: name, labels, text, installs.
    const THINGS: &[(&str, &str, &str, u64)] = &[
        (
            "react-patterns",
            "development frontend",
            "React 19 component, hook and state patterns.",
            9000,
        ),
        (
            "react-native-expert",
            "mobile",
            "Builds mobile apps with React Native and Expo.",
            4000,
        ),
        (
            "preact-signals",
            "frontend",
            "Fine-grained state for Preact.",
            300,
        ),
        (
            "java-pro",
            "languages",
            "Modern Java 21 patterns and Spring.",
            800,
        ),
        (
            "javascript-mastery",
            "languages",
            "ES2025 JavaScript guide.",
            5000,
        ),
        (
            "java-springboot",
            "awesome-copilot",
            "Spring Boot 3 with Java 21, REST and JPA.",
            22000,
        ),
        (
            "spring-boot-testing",
            "testing",
            "Slice tests and Testcontainers.",
            150,
        ),
        (
            "python-pro",
            "languages",
            "Idiomatic typed Python 3.12.",
            2000,
        ),
        (
            "kubernetes-operator",
            "devops",
            "Writes and reviews Kubernetes operators.",
            700,
        ),
        (
            "docker-compose",
            "devops",
            "Dockerfiles and compose stacks.",
            4400,
        ),
        (
            "code-review",
            "quality",
            "Reviews a diff for bugs and risky changes.",
            18000,
        ),
        (
            "security-reviewer",
            "security quality",
            "Audits code for vulnerabilities.",
            2900,
        ),
        (
            "postgres-tuning",
            "database",
            "Reads EXPLAIN plans for slow PostgreSQL queries.",
            5200,
        ),
        (
            "typescript-strict",
            "languages",
            "Tightens TypeScript: no implicit any.",
            7300,
        ),
        (
            "rust-async-patterns",
            "languages",
            "Tokio, async traits and error handling.",
            600,
        ),
        (
            "go-concurrency",
            "languages",
            "Goroutines, channels and context in Go.",
            900,
        ),
        ("golang-pro", "languages", "Idiomatic Go services.", 1100),
        ("c-sharp-pro", "languages", "Modern C# and .NET.", 500),
        (
            "cpp-modern",
            "languages",
            "C++ 20 and 23 for systems code.",
            400,
        ),
        (
            "nextjs-app-router",
            "frontend",
            "Next.js App Router and Server Components.",
            6100,
        ),
        (
            "release-notes",
            "documentation",
            "Drafts release notes from merged pull requests.",
            2800,
        ),
        (
            "dangerous-command-blocker",
            "security hooks",
            "Blocks rm -rf and other dangerous shell commands.",
            1400,
        ),
        (
            "format-on-edit",
            "formatting hooks",
            "Runs prettier on every file Claude edits.",
            3100,
        ),
        ("café-menu", "fun", "Plans a café menu. Für Köche.", 5),
        (
            "superpowers",
            "anthropic-plugin-directory",
            "Core skills library: TDD, debugging, collaboration.",
            90000,
        ),
    ];

    fn index() -> Index {
        let mut index = Index::with_capacity(THINGS.len());
        for (name, labels, text, installs) in THINGS {
            index.add(&[name], &[labels], text, *installs);
        }
        index
    }

    fn found(query: &str) -> Vec<&'static str> {
        index()
            .search(query)
            .into_iter()
            .map(|hit| THINGS[hit.index].0)
            .collect()
    }

    fn first(query: &str) -> &'static str {
        found(query).first().copied().unwrap_or("(nothing)")
    }

    #[test]
    fn words_are_cut_the_way_names_are_written() {
        let cut = |text: &str| tokenize(text).join(" ");
        assert_eq!(cut("spring-boot_testing.v2"), "spring boot testing v2");
        // A capital inside a word does not split it: JavaScript is not java.
        assert_eq!(
            cut("SpringBoot JavaScript GitHub"),
            "springboot javascript github"
        );
        assert_eq!(cut("OAuth2 and S3"), "oauth2 and s3");
        assert_eq!(cut("  React,   hooks!  "), "react hooks");
        assert_eq!(cut("C++ and C# and F#"), "c++ and c# and f#");
        assert_eq!(cut("a+b"), "a b");
        assert_eq!(cut("#hashtag +plus"), "hashtag plus");
        assert_eq!(cut("node.js / next.js"), "node js next js");
        assert_eq!(cut("@scope/pkg-name"), "scope pkg name");
        assert_eq!(cut("café ÉCOLE Für"), "café école für");
        assert_eq!(cut("проверка кода"), "проверка кода");
        assert_eq!(cut("日本語 テスト"), "日本語 テスト");
        assert_eq!(cut(""), "");
        assert_eq!(cut(" - _ . / "), "");
    }

    #[test]
    fn nothing_typed_finds_nothing() {
        for query in ["", "   ", "-", "...", "/", "!!!", "\t\n"] {
            assert!(found(query).is_empty(), "{query:?}");
        }
        assert!(Index::default().search("react").is_empty());
        assert!(Index::default().is_empty());
        assert_eq!(index().len(), THINGS.len());
    }

    #[test]
    fn a_whole_word_finds_the_thing_named_so() {
        assert_eq!(first("react"), "react-patterns");
        assert_eq!(first("docker"), "docker-compose");
        assert_eq!(first("superpowers"), "superpowers");
        assert_eq!(first("code-review"), "code-review");
        assert_eq!(first("Code Review"), "code-review");
        assert_eq!(first("CODE_REVIEW"), "code-review");
    }

    #[test]
    fn results_follow_the_typing_letter_by_letter() {
        // Each of these is found from the second letter on, and stays found.
        for (name, typed) in [
            ("react-patterns", "react-patterns"),
            ("kubernetes-operator", "kubernetes"),
            ("docker-compose", "docker"),
            ("typescript-strict", "typescript"),
            ("dangerous-command-blocker", "dangerous"),
            ("postgres-tuning", "postgres"),
            ("superpowers", "superpowers"),
        ] {
            for length in 2..=typed.len() {
                let so_far = &typed[..length];
                assert!(
                    found(so_far).contains(&name),
                    "{so_far:?} should find {name}"
                );
            }
        }
        // One letter finds names that start with it, and nothing through a description.
        assert!(found("k").contains(&"kubernetes-operator"));
        assert!(!found("k").contains(&"docker-compose"));
    }

    #[test]
    fn typing_on_closes_in_on_the_thing() {
        // What is being typed stays in the list at every step, and ends alone in it.
        let steps = [
            "re",
            "rea",
            "reac",
            "react",
            "react ",
            "react n",
            "react na",
            "react nat",
            "react native",
        ];
        for typed in steps {
            assert!(
                found(typed).contains(&"react-native-expert"),
                "{typed:?} -> {:?}",
                found(typed)
            );
        }
        assert_eq!(found("react native"), ["react-native-expert"]);
        // A second word narrows: nothing is in the longer list that was not in the shorter.
        let one = found("react ");
        let two = found("react na");
        assert!(two.len() < one.len());
        assert!(
            two.iter().all(|name| one.contains(name)),
            "{two:?} out of {one:?}"
        );
        // A finished short word no longer stands for every word that starts with it.
        assert!(found("re ").len() < found("re").len());
    }

    #[test]
    fn every_word_must_be_found_in_any_order() {
        assert_eq!(first("review code"), "code-review");
        assert_eq!(first("boot spring"), "spring-boot-testing");
        assert_eq!(found("react native"), ["react-native-expert"]);
        assert_eq!(found("native react"), ["react-native-expert"]);
        assert!(found("react kubernetes").is_empty());
        assert!(found("docker zzzz").is_empty());
        // A word can come from the name and another from the text or a label.
        assert_eq!(found("python typed"), ["python-pro"]);
        assert_eq!(found("devops docker"), ["docker-compose"]);
    }

    #[test]
    fn a_name_written_together_or_apart_is_the_same_name() {
        for query in [
            "springboot",
            "spring boot",
            "spring-boot",
            "SpringBoot",
            "spring_boot",
        ] {
            let names = found(query);
            assert!(names.contains(&"java-springboot"), "{query:?} -> {names:?}");
            assert!(
                names.contains(&"spring-boot-testing"),
                "{query:?} -> {names:?}"
            );
        }
        assert_eq!(first("nextjs"), "nextjs-app-router");
        assert_eq!(first("next js"), "nextjs-app-router");
        assert_eq!(first("next.js"), "nextjs-app-router");
        assert_eq!(first("codereview"), "code-review");
        assert_eq!(first("dockercompose"), "docker-compose");
        // While it is typed, too.
        assert!(found("springb").contains(&"spring-boot-testing"));
        assert!(found("coderev").contains(&"code-review"));
    }

    #[test]
    fn a_slip_of_the_finger_still_finds_it() {
        for (typed, name) in [
            ("pyhton", "python-pro"),
            ("pythn", "python-pro"),
            ("pythonn", "python-pro"),
            ("kubernets", "kubernetes-operator"),
            ("kuberentes", "kubernetes-operator"),
            ("kubernettes", "kubernetes-operator"),
            ("dokcer", "docker-compose"),
            ("typscript", "typescript-strict"),
            ("typescirpt", "typescript-strict"),
            ("postgress", "postgres-tuning"),
            ("secruity", "security-reviewer"),
            ("dangerus", "dangerous-command-blocker"),
            ("reveiw", "code-review"),
            ("superpowrs", "superpowers"),
        ] {
            assert!(
                found(typed).contains(&name),
                "{typed:?} should find {name}, found {:?}",
                found(typed)
            );
        }
        // And while the word is still being typed.
        assert!(found("kubrne").contains(&"kubernetes-operator"));
        assert!(found("typsc").contains(&"typescript-strict"));
    }

    #[test]
    fn short_words_are_taken_as_typed() {
        // One letter off a short word is another word.
        assert!(!found("rast").contains(&"rust-async-patterns"));
        assert!(!found("jova").contains(&"java-pro"));
        assert!(!found("gp").contains(&"go-concurrency"));
        assert!(!found("jav").contains(&"release-notes"));
        assert!(found("zzz").is_empty());
        assert!(found("xyzzy").is_empty());
        // A slip is not looked for in descriptions: too many words, too many chances.
        assert!(!found("vulnerabilties").contains(&"postgres-tuning"));
    }

    #[test]
    fn java_is_not_javascript_until_one_more_letter_is_typed() {
        let java = found("java");
        assert!(java.contains(&"java-pro"));
        assert!(java.contains(&"java-springboot"));
        assert!(!java.contains(&"javascript-mastery"), "{java:?}");
        assert!(found("javas").contains(&"javascript-mastery"));
        assert_eq!(found("javascript"), ["javascript-mastery"]);
        assert!(
            found("jav").contains(&"javascript-mastery"),
            "still typing: both are possible"
        );
        assert!(found("jav").contains(&"java-pro"));
    }

    #[test]
    fn languages_with_signs_in_their_names_are_found() {
        assert_eq!(first("c#"), "c-sharp-pro");
        assert_eq!(first("c++"), "cpp-modern");
        assert_eq!(first("go"), "go-concurrency");
        assert!(found("go").contains(&"golang-pro"));
        assert_eq!(first("golang"), "golang-pro");
        assert_eq!(first(".net"), "c-sharp-pro");
    }

    #[test]
    fn the_name_counts_more_than_a_label_and_a_label_more_than_the_text() {
        // `security` is the name of one, a label of another.
        let names = found("security");
        assert_eq!(names[0], "security-reviewer");
        assert!(names.contains(&"dangerous-command-blocker"));
        // `spring` is in two names and in one description.
        let names = found("spring");
        let place = |name: &str| names.iter().position(|found| *found == name).unwrap();
        assert!(
            place("spring-boot-testing") < place("java-pro"),
            "{names:?}"
        );
        assert!(place("java-springboot") < place("java-pro"), "{names:?}");
        // A whole word before the start of a longer one.
        let names = found("react");
        assert!(
            place_of(&names, "react-patterns") < place_of(&names, "preact-signals"),
            "{names:?}"
        );
    }

    fn place_of(names: &[&str], name: &str) -> usize {
        names
            .iter()
            .position(|found| *found == name)
            .unwrap_or_else(|| panic!("{name} is not among {names:?}"))
    }

    #[test]
    fn the_more_installed_comes_first_only_among_equal_matches() {
        // Both are named `react-…`; the more installed one leads.
        let names = found("react");
        assert!(place_of(&names, "react-patterns") < place_of(&names, "react-native-expert"));
        // The most installed thing of all does not lead a search it barely matches.
        let names = found("skills");
        assert_eq!(names, ["superpowers"]);
        let names = found("patterns");
        assert_eq!(names[0], "react-patterns");
        assert!(
            place_of(&names, "rust-async-patterns") < place_of(&names, "java-pro"),
            "{names:?}"
        );
        // An exact name beats a far more installed thing that only mentions the word.
        let mut index = Index::default();
        index.add(&["debugging"], &[], "", 3);
        index.add(
            &["superpowers"],
            &[],
            "TDD, debugging, collaboration",
            9_000_000,
        );
        assert_eq!(index.search("debugging")[0].index, 0);
    }

    #[test]
    fn equal_matches_keep_the_order_they_were_given_in() {
        let mut index = Index::default();
        for name in ["alpha-tool", "beta-tool", "gamma-tool"] {
            index.add(&[name], &[], "", 0);
        }
        let order: Vec<usize> = index.search("tool").iter().map(|hit| hit.index).collect();
        assert_eq!(order, [0, 1, 2]);
        // And the same question always has the same answer.
        assert_eq!(index.search("tool"), index.search("tool"));
    }

    #[test]
    fn other_alphabets_are_searched_like_any_other() {
        assert_eq!(first("café"), "café-menu");
        assert_eq!(first("CAFÉ"), "café-menu");
        assert_eq!(first("köche"), "café-menu");
        let mut index = Index::default();
        index.add(
            &["проверка-кода"],
            &["качество"],
            "Проверяет код перед коммитом.",
            10,
        );
        index.add(&["日本語ツール"], &[], "テスト", 1);
        assert_eq!(index.search("проверка").len(), 1);
        assert_eq!(index.search("ПРОВЕРКА")[0].index, 0);
        assert_eq!(index.search("провер")[0].index, 0);
        assert_eq!(index.search("日本語")[0].index, 1);
        assert!(index.search("код").len() == 1);
    }

    #[test]
    fn odd_things_typed_do_no_harm() {
        let index = index();
        let long_word = "a".repeat(5000);
        let many_words = "react ".repeat(500);
        for query in [
            long_word.as_str(),
            many_words.as_str(),
            "\u{0}\u{1}\u{2}",
            "💥💥💥",
            "react\u{200b}patterns",
            "../../etc/passwd",
            "<script>alert(1)</script>",
            "%s %d {} \\n",
            "ǅ ß İ",
        ] {
            let _ = index.search(query);
        }
        // A query of many words is cut off, not refused.
        assert_eq!(first(&many_words), "react-patterns");
    }

    #[test]
    fn a_few_thousand_things_are_searched_while_typing() {
        let mut index = Index::with_capacity(6000);
        for n in 0..6000u64 {
            let name = format!(
                "plugin-{}-{}",
                ["alpha", "beta", "gamma", "delta"][(n % 4) as usize],
                n
            );
            let text = format!(
                "Plugin number {n} for testing search speed with a description of ordinary length, \
                 about deployment, review, formatting and database work in a team."
            );
            index.add(&[&name], &["marketplace", "tools"], &text, n);
        }
        let started = std::time::Instant::now();
        let mut total = 0;
        for query in [
            "p",
            "pl",
            "plugin",
            "plugin al",
            "plugin alpha 59",
            "deploymnt",
            "databse review",
            "zzzz",
        ] {
            total += index.search(query).len();
        }
        let took = started.elapsed();
        assert!(total > 0);
        // Generous: this guards against a search that grows with the square of the list.
        assert!(
            took.as_millis() < 3000,
            "eight searches over 6000 things took {took:?}"
        );
    }

    #[test]
    fn slips_are_counted_as_a_person_makes_them() {
        assert_eq!(slips_between("python", "python", 1), Some(0));
        assert_eq!(
            slips_between("pyhton", "python", 1),
            Some(1),
            "two letters changed places"
        );
        assert_eq!(
            slips_between("pythn", "python", 1),
            Some(1),
            "a letter missing"
        );
        assert_eq!(
            slips_between("pythonn", "python", 1),
            Some(1),
            "a letter too many"
        );
        assert_eq!(
            slips_between("pithon", "python", 1),
            Some(1),
            "a wrong letter"
        );
        assert_eq!(slips_between("pihton", "python", 1), None);
        assert_eq!(slips_between("pihton", "python", 2), Some(2));
        assert_eq!(slips_between("kubernets", "kubernetes", 2), Some(1));
        assert_eq!(slips_between("abc", "xyz", 2), None);
        assert_eq!(slips_between("", "ab", 2), Some(2));
        assert_eq!(slips_between("", "abc", 2), None);
        assert_eq!(slips_between("ё", "е", 1), Some(1));
    }
}
