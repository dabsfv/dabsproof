// The local MCP server: read-only checks on files a seller names. It sends nothing and writes nothing, and it
// never uses the package that makes requests or payments. There is no tool and no server yet: only the result
// wording, the argument screening and the folder limit that every tool will go through.
export { type ArgumentProblem, screenArguments } from './arguments.js';
export { chooseFolder, type FileAnswer, type FileProblem, type FolderChoice, type FolderProblem } from './folder.js';
export {
  MAX_PLACES,
  PARTS,
  type PartFindings,
  type Place,
  type ResultPart,
  type ToolResult,
  toolResult,
} from './result.js';
export {
  ARGUMENT_TEXT,
  FILE_TEXT,
  FOLDER_TEXT,
  fixedSentences,
  isFixedSentence,
  RESULT_TEXT,
  RESULT_WORDS,
  type ResultKind,
  type ResultWords,
} from './wording.js';
