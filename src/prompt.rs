use serde::{Deserialize, Serialize};

/// 读者这一问针对的位置。行号从 1 开始，选区按整行计。
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum Focus {
    Selection { start_line: usize, end_line: usize },
    Line { line: usize },
}

/// 一轮提问时编辑器里的完整代码。
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CodeSnapshot {
    pub language: String,
    pub text: String,
}

/// 这一轮是提问还是改代码。提问时模型解释代码；改代码时模型只输出代码。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Mode {
    Ask,
    Edit,
}

impl Default for Mode {
    fn default() -> Self {
        Self::Ask
    }
}

/// 一次改代码的修改最后有没有进编辑器。只有历史轮次才带。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum EditState {
    Applied,
    Undone,
    Unapplied,
    NoCode,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Turn {
    pub question: String,
    pub focus: Option<Focus>,
    /// 只在会话首轮、或代码自上一轮之后有改动时携带。
    pub code: Option<CodeSnapshot>,
    /// 历史轮次里模型的回答；本轮提问时还没有。
    pub answer: Option<String>,
    /// 这一轮当初是提问还是改代码。只对历史轮次有意义：当前这一轮以
    /// `ChatRequest::mode` 为准，因为它同时决定系统提示词，两者不能自相矛盾。
    #[serde(default)]
    pub mode: Mode,
    /// 改代码轮次的修改最后有没有被应用；提问轮次没有。
    #[serde(default)]
    pub edit: Option<EditState>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatRequest {
    pub history: Vec<Turn>,
    pub turn: Turn,
    /// 旧版前端不带这个字段，按提问处理。
    #[serde(default)]
    pub mode: Mode,
}

/// OpenAI 兼容接口里的一条消息。
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Message {
    pub role: &'static str,
    pub content: String,
}

const SYSTEM_PROMPT: &str = "你是代码阅读助手，帮读者理解贴进来的代码。读者在读别人写好的代码，目的是看懂它，不是要你改写它。

回答要求：
- 用中文回答，除非读者用其他语言提问。
- 引用代码时用「第 N 行」指代，行号以对话里给出的完整代码为准。
- 先直接回答被问到的那一点，再按需要补充背景；不要大段复述读者已经能看到的代码。
- 资料不足时直说，不要猜测。";

const EDIT_SYSTEM_PROMPT: &str =
    "你是 Rust 教学助手，帮读者修改代码。读者以学习为目的，代码要尽量简练。

要求：
- 只保留达成要求所必需的部分，不加用不到的抽象、错误处理和注释。
- 优先只用标准库；读者明确要求时才用其他库，并在代码块第一行用注释写明需要在 Cargo.toml 里添加的依赖。
- 不要顺手重排或改写读者没有要求改动的部分。
- 读者会把你输出的代码原样放进编辑器，所以：
  - 只输出一个 rust 代码块，代码块之外不要有任何解释。
  - 代码块里不要带行号、省略号，也不要带只用来说明上下文的无关代码。
  - 读者让你输出完整文件时，给出完整的文件。
  - 读者让你替换某几行时，代码块里只放这几行替换后的内容，行数可以和原来不同；缩进按 | 后面的内容原样保留，不要带 | 和它前面的内容。
- 如果要求不清楚或者做不到，用一两句话说明原因，不要输出代码块。
- 读者让你只替换某几行时，如果必须改动这几行之外的代码才能完成，说明原因和还要改哪里，不要输出代码块。";

/// 加在历史里没有生效的改代码回答后面，告诉模型这次修改不算数。
const NOT_APPLIED_NOTE: &str =
    "\n\n（这次修改没有被应用，或者应用后又被撤销了。之后如果读者发来完整代码，以那一份为准。）";

/// 把历史轮次和本轮提问拼成发给模型的消息序列。
pub fn build_messages(history: &[Turn], turn: &Turn, mode: Mode) -> Vec<Message> {
    let mut messages = vec![Message {
        role: "system",
        content: match mode {
            Mode::Ask => SYSTEM_PROMPT,
            Mode::Edit => EDIT_SYSTEM_PROMPT,
        }
        .to_string(),
    }];
    for (index, past) in history.iter().enumerate() {
        messages.push(Message {
            role: "user",
            content: render_turn(past, past.mode, index > 0),
        });
        if let Some(answer) = &past.answer {
            let mut content = answer.clone();
            // 模型不知道自己给的代码读者用没用。修改没生效时要告诉它，
            // 不然它会以为代码已经是改过的样子。
            if matches!(past.edit, Some(EditState::Undone | EditState::Unapplied)) {
                content.push_str(NOT_APPLIED_NOTE);
            }
            messages.push(Message {
                role: "assistant",
                content,
            });
        }
    }
    messages.push(Message {
        role: "user",
        content: render_turn(turn, mode, !history.is_empty()),
    });
    messages
}

/// `is_resend`：这份代码是不是对已有对话的更新（而不是开场的完整代码）。
/// `mode`：这一轮是提问还是改代码。
fn render_turn(turn: &Turn, mode: Mode, is_resend: bool) -> String {
    let mut content = String::new();
    if let Some(code) = &turn.code {
        let intro = if is_resend {
            "代码有了改动，下面是最新的完整代码，以此为准。"
        } else {
            "下面是读者正在读的完整代码，之后的问题都基于这份代码。"
        };
        content.push_str(&format!(
            "{intro}每行开头的数字是行号。\n\n```{}\n{}\n```\n\n",
            code.language,
            number_lines(&code.text)
        ));
    }
    match mode {
        Mode::Ask => {
            match &turn.focus {
                Some(Focus::Selection {
                    start_line,
                    end_line,
                }) => content.push_str(&format!(
                    "【焦点】选中的是{}。\n",
                    describe_lines(*start_line, *end_line)
                )),
                Some(Focus::Line { line }) => {
                    content.push_str(&format!("【焦点】光标停在第 {line} 行。\n"))
                }
                None => {}
            }
            content.push_str("【问题】");
        }
        // 改代码时只有“有没有选区”决定替换范围：有就只替换选中的行，没有就输出完整文件。
        // 没有选区时仍把光标行告诉模型，读者可能说“改这一行”。
        Mode::Edit => {
            if let Some(Focus::Line { line }) = &turn.focus {
                content.push_str(&format!("【焦点】光标停在第 {line} 行。\n"));
            }
            match &turn.focus {
                Some(Focus::Selection {
                    start_line,
                    end_line,
                }) => content.push_str(&format!(
                    "【改代码要求】只输出替换{}的代码：",
                    describe_lines(*start_line, *end_line)
                )),
                _ => content.push_str("【改代码要求】输出完整的文件："),
            }
        }
    }
    content.push_str(&turn.question);
    content
}

/// 选中的是“第 N 行”还是“第 N–M 行”。
fn describe_lines(start_line: usize, end_line: usize) -> String {
    if start_line == end_line {
        format!("第 {start_line} 行")
    } else {
        format!("第 {start_line}–{end_line} 行")
    }
}

fn number_lines(text: &str) -> String {
    text.lines()
        .enumerate()
        .map(|(index, line)| format!("{:>4}| {line}", index + 1))
        .collect::<Vec<_>>()
        .join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn turn(question: &str, focus: Option<Focus>, code: Option<CodeSnapshot>) -> Turn {
        Turn {
            question: question.to_string(),
            focus,
            code,
            answer: None,
            mode: Mode::Ask,
            edit: None,
        }
    }

    #[test]
    fn first_turn_carries_the_numbered_code_focus_and_question() {
        let code = CodeSnapshot {
            language: "rust".to_string(),
            text: "fn main() {\n    println!(\"hi\");\n}".to_string(),
        };
        let turn = turn(
            "这个函数在做什么？",
            Some(Focus::Selection {
                start_line: 2,
                end_line: 3,
            }),
            Some(code),
        );

        let messages = build_messages(&[], &turn, Mode::Ask);

        assert_eq!(messages.len(), 2);
        assert_eq!(messages[0].role, "system");
        let user = &messages[1];
        assert_eq!(user.role, "user");
        assert!(
            user.content
                .contains("```rust\n   1| fn main() {\n   2|     println!(\"hi\");\n   3| }\n```"),
            "{}",
            user.content
        );
        assert!(user.content.contains("【焦点】选中的是第 2–3 行。"));
        assert!(user.content.ends_with("【问题】这个函数在做什么？"));
    }

    fn snapshot(text: &str) -> CodeSnapshot {
        CodeSnapshot {
            language: "javascript".to_string(),
            text: text.to_string(),
        }
    }

    #[test]
    fn follow_up_without_code_keeps_history_and_omits_the_code_block() {
        let first = Turn {
            question: "整体在做什么？".to_string(),
            focus: None,
            code: Some(snapshot("let a = 1;\r\n")),
            answer: Some("定义了一个变量。".to_string()),
            mode: Mode::Ask,
            edit: None,
        };
        let follow_up = turn("那第 1 行的分号呢？", Some(Focus::Line { line: 1 }), None);

        let messages = build_messages(&[first], &follow_up, Mode::Ask);

        let roles: Vec<_> = messages.iter().map(|message| message.role).collect();
        assert_eq!(roles, ["system", "user", "assistant", "user"]);
        assert!(
            messages[1]
                .content
                .starts_with("下面是读者正在读的完整代码")
        );
        assert!(messages[1].content.contains("   1| let a = 1;\n"));
        assert_eq!(messages[2].content, "定义了一个变量。");
        assert_eq!(
            messages[3].content,
            "【焦点】光标停在第 1 行。\n【问题】那第 1 行的分号呢？"
        );
    }

    #[test]
    fn code_sent_again_after_history_is_marked_as_an_update() {
        let first = Turn {
            question: "整体在做什么？".to_string(),
            focus: None,
            code: Some(snapshot("let a = 1;")),
            answer: Some("定义了一个变量。".to_string()),
            mode: Mode::Ask,
            edit: None,
        };
        let second = turn("现在呢？", None, Some(snapshot("let a = 2;")));

        let messages = build_messages(&[first], &second, Mode::Ask);

        assert!(
            messages[3]
                .content
                .starts_with("代码有了改动，下面是最新的完整代码，以此为准。")
        );
        assert!(messages[3].content.contains("   1| let a = 2;"));
    }

    #[test]
    fn single_line_selection_reads_as_one_line() {
        let turn = turn(
            "这行？",
            Some(Focus::Selection {
                start_line: 2,
                end_line: 2,
            }),
            None,
        );

        let messages = build_messages(&[], &turn, Mode::Ask);

        assert_eq!(
            messages[1].content,
            "【焦点】选中的是第 2 行。\n【问题】这行？"
        );
    }

    #[test]
    fn request_is_deserialized_from_the_shape_the_frontend_sends() {
        let request: ChatRequest = serde_json::from_str(
            r#"{"history":[],"turn":{"question":"这行？","focus":{"kind":"selection","startLine":12,"endLine":18}}}"#,
        )
        .unwrap();

        assert!(request.history.is_empty());
        assert_eq!(request.turn.question, "这行？");
        assert_eq!(
            request.turn.focus,
            Some(Focus::Selection {
                start_line: 12,
                end_line: 18,
            })
        );
        assert!(request.turn.code.is_none());
        assert!(request.turn.answer.is_none());
    }

    #[test]
    fn edit_mode_asks_for_the_whole_file_when_nothing_is_selected() {
        let request: ChatRequest = serde_json::from_str(
            r#"{"mode":"edit","history":[],"turn":{"question":"生成一个最简的 hello world"}}"#,
        )
        .unwrap();

        let messages = build_messages(&request.history, &request.turn, request.mode);

        assert_eq!(request.mode, Mode::Edit);
        // 改代码用另一套提示词：代码要简练，而且只输出代码。
        assert!(
            messages[0].content.contains("简练"),
            "{}",
            messages[0].content
        );
        assert!(messages[0].content.contains("只输出一个 rust 代码块"));
        assert!(!messages[0].content.contains("看懂它"));
        assert_eq!(
            messages[1].content,
            "【改代码要求】输出完整的文件：生成一个最简的 hello world"
        );
    }

    #[test]
    fn edit_mode_asks_only_for_the_selected_lines() {
        let request: ChatRequest = serde_json::from_str(
            r#"{"mode":"edit","history":[],"turn":{"question":"改成用迭代器","focus":{"kind":"selection","startLine":2,"endLine":3}}}"#,
        )
        .unwrap();

        let messages = build_messages(&request.history, &request.turn, request.mode);

        assert_eq!(
            messages[1].content,
            "【改代码要求】只输出替换第 2–3 行的代码：改成用迭代器"
        );
    }

    #[test]
    fn edit_turns_in_history_are_labelled_as_change_requests() {
        let first = Turn {
            question: "生成一个 hello world".to_string(),
            focus: None,
            code: None,
            answer: Some("```rust\nfn main() {}\n```".to_string()),
            mode: Mode::Edit,
            edit: None,
        };
        let follow_up = turn("这里为什么不用返回值？", None, None);

        let messages = build_messages(&[first], &follow_up, Mode::Ask);

        assert_eq!(
            messages[1].content,
            "【改代码要求】输出完整的文件：生成一个 hello world"
        );
        assert_eq!(messages[2].content, "```rust\nfn main() {}\n```");
        assert!(
            messages[3]
                .content
                .ends_with("【问题】这里为什么不用返回值？")
        );
    }

    #[test]
    fn mode_defaults_to_asking_when_the_request_does_not_say() {
        let request: ChatRequest =
            serde_json::from_str(r#"{"history":[],"turn":{"question":"这行？"}}"#).unwrap();

        assert_eq!(request.mode, Mode::Ask);
        assert_eq!(request.turn.mode, Mode::Ask);
    }

    #[test]
    fn edit_prompt_spells_out_what_goes_in_the_code_block() {
        let request: ChatRequest =
            serde_json::from_str(r#"{"mode":"edit","history":[],"turn":{"question":"改一下"}}"#)
                .unwrap();

        let system = build_messages(&request.history, &request.turn, request.mode)[0]
            .content
            .clone();

        // 前端会把代码块原样写进编辑器：替换几行时，里面只能放这几行替换后的内容。
        assert!(system.contains("只放这几行替换后的内容"), "{system}");
        assert!(system.contains("不要带行号"), "{system}");
        // 选区不够用时不能自己改成输出整份文件，因为前端会把它拼进选区。这条只针对
        // 替换几行的情况：输出完整文件时没有“这几行”，不能让模型因此不给代码。
        assert!(
            system.contains("读者让你只替换某几行时，如果必须改动这几行之外的代码才能完成"),
            "{system}"
        );
        // 做不到时说明原因，不要硬给一份代码。
        assert!(system.contains("不要输出代码块"), "{system}");
        // 输入的每行前面有“   N| ”，缩进不能把它也算进去。
        assert!(system.contains("不要带 | 和它前面的内容"), "{system}");
        // 替换几行时依赖注释只能落在代码块开头，而不是文件开头。
        assert!(system.contains("代码块第一行"), "{system}");
    }

    #[test]
    fn edit_mode_still_tells_the_model_where_the_cursor_is() {
        // 只把光标停在某一行说“改这一行”时，模型仍然替换整份文件，但得知道是哪一行。
        let request: ChatRequest = serde_json::from_str(
            r#"{"mode":"edit","history":[],"turn":{"question":"精简一下","focus":{"kind":"line","line":2}}}"#,
        )
        .unwrap();

        let messages = build_messages(&request.history, &request.turn, request.mode);

        assert_eq!(
            messages[1].content,
            "【焦点】光标停在第 2 行。\n【改代码要求】输出完整的文件：精简一下"
        );
    }

    #[test]
    fn the_request_mode_wins_over_the_turns_own_mode() {
        let request: ChatRequest = serde_json::from_str(
            r#"{"mode":"edit","history":[],"turn":{"question":"改一下","mode":"ask"}}"#,
        )
        .unwrap();

        let messages = build_messages(&request.history, &request.turn, request.mode);

        // 系统提示词和用户消息都按请求级的 mode 来，两者不自相矛盾。
        assert!(
            messages[0].content.contains("简练"),
            "{}",
            messages[0].content
        );
        assert_eq!(messages[1].content, "【改代码要求】输出完整的文件：改一下");
    }

    #[test]
    fn history_turns_saved_without_a_mode_are_questions() {
        let request: ChatRequest = serde_json::from_str(
            r#"{"history":[{"question":"之前的问题","answer":"之前的回答"}],"turn":{"question":"现在呢？"}}"#,
        )
        .unwrap();

        let messages = build_messages(&request.history, &request.turn, request.mode);

        assert_eq!(messages[1].content, "【问题】之前的问题");
    }

    #[test]
    fn history_edit_turns_that_were_not_applied_say_so() {
        let request: ChatRequest = serde_json::from_str(
            r#"{"history":[
                {"question":"改成用迭代器","focus":null,"code":null,"answer":"```rust\nvalues.iter().sum()\n```","mode":"edit","edit":"undone"},
                {"question":"再来一次","focus":null,"code":null,"answer":"```rust\nvalues.iter().sum()\n```","mode":"edit","edit":"unapplied"},
                {"question":"又来一次","focus":null,"code":null,"answer":"```rust\nvalues.iter().sum()\n```","mode":"edit","edit":"applied"},
                {"question":"随便改改","focus":null,"code":null,"answer":"我需要更多信息。","mode":"edit","edit":"no-code"}
            ],"turn":{"question":"现在呢？"}}"#,
        )
        .unwrap();

        let messages = build_messages(&request.history, &request.turn, request.mode);

        // 撤销过和没有应用的修改：模型要知道它没有生效，不然会以为代码已经是改过的样子。
        for answer in [&messages[2].content, &messages[4].content] {
            assert!(answer.ends_with(NOT_APPLIED_NOTE), "{answer}");
        }
        // 说明接在模型自己的回答后面，要写明之后的完整代码是读者发来的。
        assert!(
            NOT_APPLIED_NOTE.contains("读者发来完整代码"),
            "{NOT_APPLIED_NOTE}"
        );
        // 生效的修改和没有代码的回答都不加说明。
        assert_eq!(messages[6].content, "```rust\nvalues.iter().sum()\n```");
        assert_eq!(messages[8].content, "我需要更多信息。");
    }
}
