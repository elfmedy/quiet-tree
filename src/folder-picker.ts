import { type App, FuzzySuggestModal, type TFolder } from "obsidian";

export class FolderPicker extends FuzzySuggestModal<TFolder> {
  constructor(
    app: App,
    private choose: (path: string) => void,
    placeholder: string,
    private includeRoot = false,
  ) {
    super(app);
    this.setPlaceholder(placeholder);
  }
  getItems() {
    return this.app.vault.getAllFolders(this.includeRoot);
  }
  getItemText(folder: TFolder) {
    return folder.path;
  }
  onChooseItem(folder: TFolder) {
    this.choose(folder.path);
  }
}
