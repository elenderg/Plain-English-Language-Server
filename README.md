# Plain English Language Server


[<img src="logo.png" width="500" alt="Plain English Language Server"/>](logo.png)

Complete language support for Plain English in Visual Studio Code.

## Description

The Plain English Language Server extends Visual Studio Code with intelligent language features for the [Plain English](https://github.com/ElenderG/plain-english) programming language.

The language server analyzes source code, understands declarations and relationships between symbols, and provides intelligent navigation, diagnostics, symbol search, references, renaming, syntax highlighting and automatic formatting.

## Hover  
[<img src="./funcionalidades/hover0.png" width="500" alt="Hover information in Visual Studio Code"/>](./funcionalidades/hover0.png)
[<img src="./funcionalidades/hover1.png" width="500" alt="Hover information in Visual Studio Code"/>](./funcionalidades/hover1.png)
[<img src="./funcionalidades/hover2.png" width="500" alt="Hover information in Visual Studio Code"/>](./funcionalidades/hover2.png)
[<img src="./funcionalidades/hover3.png" width="500" alt="Hover information in Visual Studio Code"/>](./funcionalidades/hover3.png)
[<img src="./funcionalidades/hover4.png" width="500" alt="Hover information in Visual Studio Code"/>](./funcionalidades/hover4.png)

## Language diagnostics  
[<img src="./funcionalidades/problemas.png" width="500" alt="Language diagnostics in Visual Studio Code"/>](./funcionalidades/problemas.png)

## Document symbols  
[<img src="./funcionalidades/estrutura.png" width="500" alt="Document symbols in Visual Studio Code"/>](./funcionalidades/estrutura.png)


Plain English is a general-purpose programming language designed to prioritize readability and comprehensibility. It was created by [Elender Gallas](https://www.linkedin.com/in/elender/) and [Élisson Gallas](https://www.linkedin.com/in/elissongois/).

For more information about the language, visit the [official documentation](https://plain-english.gitbook.io/documentacao).

## Features

### Code Navigation

- **Go to Definition** — Navigate to types, routines, variables, and structure fields, including declarations in other files.
- **Find All References** — Find every reference to a symbol throughout the workspace.
- **Rename Symbol** — Rename types, routines, fields, and variables across multiple files.
- **Workspace Symbols** — Search for declarations across workspace folders.

### Code Intelligence

- **Document Symbols** — Browse types, global variables, routines, parameters, local variables, and structure fields.
- **Diagnostics** — Identify syntax errors, unresolved references, invalid declarations, incompatible arguments, and other semantic problems.
- **Semantic Analysis** — Understand type inheritance, pointers, structures, computed fields, and overloaded routines.

### Code Formatting

- Consistent two-space indentation.
- Automatic indentation of structure fields and routine bodies.
- Formatting of conditional and loop blocks.
- Automatic line wrapping for supported expressions.
- Preservation of strings and comments.

### Types and Variables

- Primitive types: byte and estrutura.
- Derived types and type aliases.
- Scalar types with integer multipliers.
- Pointer types and structure declarations.
- Structure fields, including unions, references, and byte arrays.
- Global variables and inferred types from literal initializers.
- Case-insensitive type and identifier resolution.

Example:

```plain
A name is a string.
An age is a number.

A person has
  A name,
  A string called last name and
  An age.

The customer is a person.
```

### Routines and Functions

- Routine and function declarations.
- Parameters and return types.
- Alternate routine names.
- Routine overloading.
- Parameter compatibility through type inheritance.
- Local variable declarations and parameter preservation.
- Boolean functions and predicates.

Example:

```plain
To run:
  Put "John" in the customer's name.
  Put "Doe" in the customer's last name.
  Put 18 in the customer's age.
  If the customer is a minor,
    Write "The customer is a minor.".

To decide if a person is a minor:
  If the person's age is less than 18, say yes.
  Say no.
```
<div class="border rounded-2 repository-og-image js-repository-image-container" style="background-image: url('https://repository-images.githubusercontent.com/708089439/a8197328-7d2b-4c04-82a0-ad01f62d9fdb')"></div>
### Statements and Expressions

- Conditional statements.
- Loop control with `Loop`, `break`, and `repeat`.
- Early returns.
- Arithmetic and string expressions.
- Null values and pointer operations.
- Structure field access, including chained access.
- Computed structure fields.
- Type operators such as `whereabouts`, `magnitude`, and `target`.

### Built-in Instructions

The language server recognizes and validates special instructions, including:

- `Intel`
- `Push`
- `Allocate memory for`
- `Point`
- `Call`
- `Exit`
- `Privatize`
- `Say`

### Comments and Literals

The parser recognizes:

- Line comments beginning with `\`.
- Block comments delimited by `[ ... ]`.
- Quoted strings with doubled-quote escaping.
- Decimal integers, fractions, mixed numbers, and hexadecimal values.
- Boolean and null literals.

Plain English code fences tagged with `plain` are syntax-highlighted in Markdown
files and their preview.

### Language Understanding

- Type declarations and inheritance.
- Structures, unions, pointers, and references.
- Global and local variables.
- Routine and function declarations.
- Routine overloading and parameter resolution.
- Conditional statements and loops.
- Arithmetic and string expressions.
- Built-in instructions and special language constructs.

## Requirements

- Visual Studio Code.
- Plain English source files (`.plain`).

The extension uses Windows-1252 (`windows1252`) as the default encoding for Plain English files.

## Installation

Install the extension directly from the Visual Studio Code Marketplace or search for **Plain English Language Server** in the Extensions view (`Ctrl+Shift+X`).

After installation, open any `.plain` file to activate the language server.

## Related Projects

- [Plain English](https://github.com/elenderg/Plain-English-Compiler — The programming language, compiler, and documentation.

## Development

To build and test the extension locally:

1. Clone the repository.
2. Install dependencies:

```bash
npm install
```

3. Open the project folder in Visual Studio Code.
4. Press `Ctrl+Shift+B` to compile in watch mode.
5. Press `F5` to launch an Extension Development Host.

Run the test suite with:

```bash
npm test
```

## Related Projects

- [Plain English](https://github.com/elenderg/Plain-English-Compiler) — The programming language, compiler, and documentation.

- [osmosian](https://github.com/Folds/osmosian) — the CAL IDE includin a compiler, editor, writer, and desktop.

## Support and Feedback

For bug reports, suggestions, or feature requests, visit the [GitHub Issues](https://github.com/ElenderG/plain-english/issues) page.

## Changelog

See [CHANGELOG.md](CHANGELOG.md) for a history of changes and improvements.

