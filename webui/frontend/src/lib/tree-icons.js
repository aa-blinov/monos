// Иконки дерева и боковой панели. Здесь перечислены именованные импорты, а не
// весь набор lucide: namespace-импорт (`import * as Icon`) не даёт сборщику
// выбросить неиспользуемые иконки, и в бандл уезжала вся библиотека.
import {
  AlertTriangle, Archive, BarChart, Beaker, BookOpen, Bookmark, Briefcase, Building,
  Calendar, Camera, Check, CheckSquare, ChevronRight, Clipboard, Code, Coffee, Compass, Database,
  FileText, Flame, Folder, FolderOpen, Globe, GraduationCap, Hash, Heart, Home, Inbox,
  Layers, LayoutGrid, LayoutTemplate, Leaf, Lightbulb, Lock, Map, MoreHorizontal, Music,
  Palette, Paperclip, Puzzle, RefreshCw, Rocket, Settings, Share2, SlidersHorizontal, Star,
  Tag, Target, Terminal, TerminalSquare, Trash2, Users, Wallet, Waypoints, X,
} from 'lucide-svelte';

export const Icon = {
  AlertTriangle, Archive, BarChart, Beaker, BookOpen, Bookmark, Briefcase, Building,
  Calendar, Camera, Check, CheckSquare, ChevronRight, Clipboard, Code, Coffee, Compass, Database,
  FileText, Flame, Folder, FolderOpen, Globe, GraduationCap, Hash, Heart, Home, Inbox,
  Layers, LayoutGrid, LayoutTemplate, Leaf, Lightbulb, Lock, Map, MoreHorizontal, Music,
  Palette, Paperclip, Puzzle, RefreshCw, Rocket, Settings, Share2, SlidersHorizontal, Star,
  Tag, Target, Terminal, TerminalSquare, Trash2, Users, Wallet, Waypoints, X,
};

export const pickerIconMap = {
  folder: Icon.Folder,
  'folder-open': Icon.FolderOpen,
  inbox: Icon.Inbox,
  archive: Icon.Archive,
  layers: Icon.Layers,
  'file-text': Icon.FileText,
  'book-open': Icon.BookOpen,
  clipboard: Icon.Clipboard,
  'graduation-cap': Icon.GraduationCap,
  calendar: Icon.Calendar,
  'chart-bar': Icon.BarChart,
  target: Icon.Target,
  briefcase: Icon.Briefcase,
  building: Icon.Building,
  code: Icon.Code,
  terminal: Icon.Terminal,
  database: Icon.Database,
  beaker: Icon.Beaker,
  lightbulb: Icon.Lightbulb,
  rocket: Icon.Rocket,
  flame: Icon.Flame,
  compass: Icon.Compass,
  globe: Icon.Globe,
  map: Icon.Map,
  palette: Icon.Palette,
  camera: Icon.Camera,
  music: Icon.Music,
  puzzle: Icon.Puzzle,
  tag: Icon.Tag,
  lock: Icon.Lock,
  home: Icon.Home,
  heart: Icon.Heart,
  star: Icon.Star,
  coffee: Icon.Coffee,
  leaf: Icon.Leaf,
  wallet: Icon.Wallet,
};
