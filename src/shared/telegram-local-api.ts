import { openAsBlob } from "node:fs";
import path from "node:path";
import { UserVisibleError } from "./errors.js";

interface LocalTelegramApiClientOptions {
  baseUrl: string;
  botToken: string;
}

export class LocalTelegramApiClient {
  constructor(private readonly options: LocalTelegramApiClientOptions) {}

  private buildUrl(method: string): string {
    return new URL(`/bot${this.options.botToken}/${method}`, this.options.baseUrl).toString();
  }

  private async parseResponse<T>(response: Response, method: string): Promise<T> {
    const payload = (await response.json()) as {
      ok: boolean;
      result?: T;
      description?: string;
    };

    if (!response.ok || !payload.ok || payload.result === undefined) {
      throw new UserVisibleError(payload.description ?? `Telegram API error at ${method}`);
    }

    return payload.result;
  }

  private async requestJson<T>(method: string, body: Record<string, unknown>): Promise<T> {
    const response = await fetch(this.buildUrl(method), {
      method: "POST",
      headers: {
        "content-type": "application/json"
      },
      body: JSON.stringify(body)
    });

    return this.parseResponse<T>(response, method);
  }

  private async requestForm<T>(method: string, body: FormData): Promise<T> {
    const response = await fetch(this.buildUrl(method), {
      method: "POST",
      body
    });

    return this.parseResponse<T>(response, method);
  }

  private async buildFileForm(
    fieldName: "document" | "audio" | "video",
    chatId: number | string,
    localPath: string,
    caption?: string
  ): Promise<FormData> {
    const form = new FormData();
    const fileName = path.basename(localPath);
    const fileBlob = await openAsBlob(localPath);

    form.set("chat_id", String(chatId));
    form.set(fieldName, fileBlob, fileName);

    if (caption) {
      form.set("caption", caption);
    }

    if (fieldName === "video") {
      form.set("supports_streaming", "true");
    }

    return form;
  }

  async editMessageText(chatId: number | string, messageId: number, text: string): Promise<void> {
    await this.requestJson("editMessageText", {
      chat_id: chatId,
      message_id: messageId,
      text
    });
  }

  async sendDocumentFromPath(chatId: number | string, localPath: string, caption?: string): Promise<void> {
    await this.requestForm("sendDocument", await this.buildFileForm("document", chatId, localPath, caption));
  }

  async sendAudioFromPath(chatId: number | string, localPath: string, caption?: string): Promise<void> {
    await this.requestForm("sendAudio", await this.buildFileForm("audio", chatId, localPath, caption));
  }

  async sendVideoFromPath(chatId: number | string, localPath: string, caption?: string): Promise<void> {
    await this.requestForm("sendVideo", await this.buildFileForm("video", chatId, localPath, caption));
  }
}
