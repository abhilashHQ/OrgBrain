package syncd

import (
	"encoding/json"
	"encoding/xml"
	"errors"
	"io"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

// Jira bodies are Atlassian Document Format. Confluence storage XHTML is parsed into the same nodes.
type adfNode struct {
	Type    string
	Text    string
	Attrs   map[string]any
	Content []adfNode
}

func (n *adfNode) UnmarshalJSON(raw []byte) error {
	if raw[0] == '"' {
		n.Type = "text"
		return json.Unmarshal(raw, &n.Text)
	}
	type plain adfNode
	return json.Unmarshal(raw, (*plain)(n))
}

func (n adfNode) attr(name string) string {
	value, _ := n.Attrs[name].(string)
	return value
}

var adfInline = map[string]bool{"text": true, "hardBreak": true, "mention": true, "emoji": true, "inlineCard": true,
	"date": true, "status": true, "mediaInline": true, "inline": true}

func (n adfNode) raw() string {
	var out strings.Builder
	out.WriteString(n.Text)
	for _, child := range n.Content {
		out.WriteString(child.raw())
	}
	return out.String()
}

// blocks puts each block on its own line and joins runs of inline nodes.
func (n adfNode) blocks() string {
	var lines []string
	var line strings.Builder
	add := func(text string) {
		if strings.TrimSpace(text) != "" {
			lines = append(lines, text)
		}
	}
	flush := func() {
		add(strings.TrimSpace(line.String()))
		line.Reset()
	}
	for _, child := range n.Content {
		if adfInline[child.Type] {
			line.WriteString(child.text())
			continue
		}
		flush()
		add(child.text())
	}
	flush()
	return strings.Join(lines, "\n")
}

func (n adfNode) text() string {
	switch n.Type {
	case "text":
		return n.Text
	case "hardBreak":
		return "\n"
	case "inline":
		var out strings.Builder
		for _, child := range n.Content {
			out.WriteString(child.text())
		}
		return out.String()
	case "mention":
		return "@" + strings.TrimPrefix(n.attr("text"), "@")
	case "emoji":
		if text := n.attr("text"); text != "" {
			return text
		}
		return n.attr("shortName")
	case "inlineCard", "blockCard", "embedCard":
		return n.attr("url")
	case "date":
		ms, _ := strconv.ParseInt(n.attr("timestamp"), 10, 64)
		return time.UnixMilli(ms).UTC().Format(time.DateOnly)
	case "status":
		return n.attr("text")
	case "media", "mediaInline":
		return n.attr("alt")
	case "heading":
		level, _ := n.Attrs["level"].(float64)
		if text := n.blocks(); text != "" {
			return strings.Repeat("#", min(max(int(level), 1), 6)) + " " + text
		}
		return ""
	case "codeBlock":
		return "```" + n.attr("language") + "\n" + strings.Trim(n.raw(), "\n") + "\n```"
	case "bulletList", "orderedList":
		var items []string
		for _, child := range n.Content {
			text := child.text()
			if strings.TrimSpace(text) == "" {
				continue
			}
			marker := "- "
			if n.Type == "orderedList" {
				marker = strconv.Itoa(len(items)+1) + ". "
			}
			items = append(items, marker+strings.ReplaceAll(text, "\n", "\n  "))
		}
		return strings.Join(items, "\n")
	case "taskItem":
		if n.attr("state") == "DONE" {
			return "[x] " + n.blocks()
		}
		return "[ ] " + n.blocks()
	case "tableRow":
		var cells []string
		for _, cell := range n.Content {
			if cell.Type != "text" {
				cells = append(cells, strings.ReplaceAll(cell.blocks(), "\n", " "))
			}
		}
		return strings.Join(cells, " | ")
	case "expand", "nestedExpand":
		return strings.TrimSpace(n.attr("title") + "\n" + n.blocks())
	}
	return n.blocks()
}

func storageText(value string) (string, error) {
	decoder := xml.NewDecoder(strings.NewReader(value))
	decoder.Strict = false
	decoder.Entity = xml.HTMLEntity
	content, err := storageNodes(decoder, false)
	if !errors.Is(err, io.EOF) {
		return "", err
	}
	return adfNode{Content: content}.blocks(), nil
}

var storageSpace = regexp.MustCompile(`\s+`)

func storageName(name xml.Name) string {
	if name.Space == "" {
		return name.Local
	}
	return name.Space + ":" + name.Local
}

// storageNodes reads up to the enclosing end tag, or returns io.EOF with the top-level nodes.
func storageNodes(decoder *xml.Decoder, verbatim bool) ([]adfNode, error) {
	var nodes []adfNode
	for {
		token, err := decoder.Token()
		if err != nil {
			return nodes, err
		}
		switch token := token.(type) {
		case xml.EndElement:
			return nodes, nil
		case xml.CharData:
			text := string(token)
			if !verbatim {
				text = storageSpace.ReplaceAllString(text, " ")
			}
			nodes = append(nodes, adfNode{Type: "text", Text: text})
		case xml.StartElement:
			name := storageName(token.Name)
			children, err := storageNodes(decoder, verbatim || name == "pre" || name == "ac:plain-text-body")
			if errors.Is(err, io.EOF) {
				err = io.ErrUnexpectedEOF
			}
			if err != nil {
				return nil, err
			}
			nodes = append(nodes, storageNode(name, token.Attr, children)...)
		}
	}
}

func storageNode(name string, attributes []xml.Attr, children []adfNode) []adfNode {
	attrs := make(map[string]any, len(attributes))
	for _, attribute := range attributes {
		attrs[storageName(attribute.Name)] = attribute.Value
	}
	node := adfNode{Type: name, Attrs: attrs, Content: children}
	switch name {
	case "h1", "h2", "h3", "h4", "h5", "h6":
		node.Type, attrs["level"] = "heading", float64(name[1]-'0')
	case "br":
		node.Type = "hardBreak"
	case "ul":
		node.Type = "bulletList"
	case "ol":
		node.Type = "orderedList"
	case "tr":
		node.Type = "tableRow"
	case "pre":
		node.Type = "codeBlock"
	case "a", "abbr", "b", "big", "cite", "code", "del", "em", "font", "i", "ins", "kbd", "label", "mark", "s", "small", "span",
		"strike", "strong", "sub", "sup", "u", "ac:inline-comment-marker", "ac:link-body", "ac:plain-text-link-body":
		node.Type = "inline"
	case "time":
		return []adfNode{{Type: "text", Text: node.attr("datetime")}}
	case "ac:emoticon":
		return []adfNode{{Type: "text", Text: node.attr("ac:emoji-fallback")}}
	case "ri:page", "ri:blog-post":
		node.Type = "linkTarget"
		return []adfNode{node}
	case "ac:link":
		node.Type = "inline"
		if strings.TrimSpace(node.text()) == "" {
			for _, child := range children {
				if child.Type == "linkTarget" {
					return []adfNode{{Type: "text", Text: child.attr("ri:content-title")}}
				}
			}
		}
	case "ac:task":
		node.Type = "taskItem"
		for _, child := range children {
			if child.Type == "taskStatus" && strings.TrimSpace(child.Text) == "complete" {
				attrs["state"] = "DONE"
			}
		}
		node.Content = slices.DeleteFunc(children, func(child adfNode) bool { return child.Type == "taskStatus" })
	case "ac:task-status":
		return []adfNode{{Type: "taskStatus", Text: node.raw()}}
	case "ac:parameter":
		return []adfNode{{Type: "parameter", Attrs: map[string]any{"name": node.attr("ac:name"), "value": node.raw()}}}
	case "ac:structured-macro":
		if macro := node.attr("ac:name"); macro == "code" || macro == "noformat" {
			node.Type = "codeBlock"
			for _, child := range children {
				if child.Type == "parameter" && child.attr("name") == "language" {
					attrs["language"] = child.attr("value")
				}
			}
			node.Content = slices.DeleteFunc(children, func(child adfNode) bool { return child.Type != "ac:plain-text-body" })
		} else if strings.TrimSpace(node.blocks()) == "" {
			// A macro without a body must not break the sentence it sits in.
			return nil
		}
	case "ac:image", "ac:placeholder", "ac:task-id", "ac:task-uuid", "ac:adf-attribute", "ac:adf-fallback", "script", "style":
		return nil
	}
	return []adfNode{node}
}
