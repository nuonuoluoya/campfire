// 由脚本生成。只在读取某一册时载入其正文。
exports.books = [
  {
    "id": "yijian",
    "title": "逸剑风云决",
    "version": "PC · 1.24.32｜烟尘回响／碧海仙踪／武家旧事",
    "tag": "江湖卷",
    "theme": "red",
    "rev": "48dc73e0",
    "chapters": 15,
    "steps": 55,
    "tasks": 237,
    "total": 228,
    "groups": 20,
    "items": 1557,
    "series": "逸剑风云决",
    "genre": "武侠 RPG",
    "aliases": [
      "逸剑",
      "逸剑风云诀",
      "yjfyj",
      "yijian",
      "Wandering Sword",
      "武侠角色扮演"
    ]
  }
]
exports.read = function (id) {
  switch (id) {
    case 'yijian': return require('./yijian')
    default: return null
  }
}
