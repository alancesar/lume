"""Source positions of YAML nodes, plus duplicate-key detection.

``yaml.safe_load`` drops node marks, so the text is composed once into a node
tree (``SafeLoader``, nothing is constructed) and walked to build a map from
config paths to 1-based (line, column).

Convention: a path resolves to the position of its *value* node. Where the
problem is the key itself (unknown or duplicate key) use ``key_position``.
A path with no node falls back to the nearest ancestor that has one (a missing
field points at the mapping that lacks it). The empty path has no position.

Aliases: an aliased node reports the position of its anchor, and is walked only
the first time it is reached (so alias fan-out stays linear); paths below later
references have no entries and fall back to the alias itself. Merge keys (``<<``)
are not expanded, so errors inside merged content fall back to the nearest
ancestor.
"""

from dataclasses import dataclass, field

import yaml

Path = tuple[str | int, ...]
Position = tuple[int, int]


@dataclass(frozen=True)
class DuplicateKey:
    path: Path
    key: str
    position: Position
    first: Position


@dataclass
class Positions:
    values: dict[Path, Position] = field(default_factory=dict)
    keys: dict[Path, Position] = field(default_factory=dict)
    duplicates: list[DuplicateKey] = field(default_factory=list)

    def value_position(self, path: Path) -> Position | None:
        if not path:
            return None
        for end in range(len(path), -1, -1):
            found = self.values.get(path[:end])
            if found is not None:
                return found
        return None

    def key_position(self, path: Path) -> Position | None:
        return self.keys.get(path) or self.value_position(path)


def _pos(node: yaml.Node) -> Position:
    return node.start_mark.line + 1, node.start_mark.column + 1


def compose_positions(text: str) -> Positions:
    """Raises ``yaml.YAMLError`` on invalid YAML."""
    positions = Positions()
    root = yaml.compose(text, Loader=yaml.SafeLoader)
    if root is not None:
        _walk(root, (), positions, set())
    return positions


def _walk(node: yaml.Node, path: Path, out: Positions, seen: set[int]) -> None:
    out.values[path] = _pos(node)
    if id(node) in seen:  # alias (shared or cyclic): do not descend again
        return
    seen.add(id(node))
    if isinstance(node, yaml.MappingNode):
        first_seen: dict[tuple[str, str], Position] = {}
        for key_node, value_node in node.value:
            if not isinstance(key_node, yaml.ScalarNode):
                continue
            key = str(key_node.value)
            child = (*path, key)
            ident = (key_node.tag, key)
            if ident in first_seen:
                out.duplicates.append(DuplicateKey(path, key, _pos(key_node), first_seen[ident]))
                continue
            first_seen[ident] = _pos(key_node)
            out.keys[child] = _pos(key_node)
            _walk(value_node, child, out, seen)
    elif isinstance(node, yaml.SequenceNode):
        for index, item in enumerate(node.value):
            _walk(item, (*path, index), out, seen)
