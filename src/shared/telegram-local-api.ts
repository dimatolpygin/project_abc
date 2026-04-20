import { openAsBlob } from "node:fs";
import path from "node:path";
import { UserVisibleError } from "./errors.js";
import type { InlineKeyboardMarkup } from "./request-card.js";

interface LocalTelegramApiClientOptions {
  baseUrl: string;
  botToken: string;
}

interface TelegramMessage {
  message_id: number;
  video?: { file_id: string };
  audio?: { file_id: string };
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
    caption?: string,
    replyMarkup?: InlineKeyboardMarkup
  ): Promise<FormData> {
    const form = new FormData();
    const fileName = path.basename(localPath);
    const fileBlob = await openAsBlob(localPath);

    form.set("chat_id", String(chatId));
    form.set(fieldName, fileBlob, fileName);

    if (caption) {
      form.set("caption", caption);
      form.set("parse_mode", "HTML");
    }

    if (replyMarkup) {
      form.set("reply_markup", JSON.stringify(replyMarkup));
    }

    if (fieldName === "video") {
      form.set("supports_streaming", "true");
    }

    return form;
  }

  async editMessageText(
    chatId: number | string,
    messageId: number,
    text: string,
    replyMarkup?: InlineKeyboardMarkup
  ): Promise<void> {
    await this.requestJson("editMessageText", {
      chat_id: chatId,
      message_id: messageId,
      text,
      ...(replyMarkup ? { reply_markup: replyMarkup } : {})
    });
  }

  async editMessageCaption(
    chatId: number | string,
    messageId: number,
    caption: string,
    replyMarkup?: InlineKeyboardMarkup
  ): Promise<void> {
    await this.requestJson("editMessageCaption", {
      chat_id: chatId,
      message_id: messageId,
      caption,
      ...(replyMarkup ? { reply_markup: replyMarkup } : {})
    });
  }

  async deleteMessage(chatId: number | string, messageId: number): Promise<void> {
    await this.requestJson("deleteMessage", {
      chat_id: chatId,
      message_id: messageId
    });
  }

  async sendPhotoByUrl(
    chatId: number | string,
    photoUrl: string,
    caption?: string,
    replyMarkup?: InlineKeyboardMarkup
  ): Promise<number> {
    const msg = await this.requestJson<TelegramMessage>("sendPhoto", {
      chat_id: chatId,
      photo: photoUrl,
      ...(caption ? { caption, parse_mode: "HTML" } : {}),
      ...(replyMarkup ? { reply_markup: replyMarkup } : {})
    });
    return msg.message_id;
  }

  async sendDocumentFromPath(chatId: number | string, localPath: string, caption?: string): Promise<void> {
    await this.requestForm("sendDocument", await this.buildFileForm("document", chatId, localPath, caption));
  }

  async sendAudioFromPath(chatId: number | string, localPath: string, caption?: string): Promise<string> {
    const msg = await this.requestForm<TelegramMessage>("sendAudio", await this.buildFileForm("audio", chatId, localPath, caption));
    return msg.audio?.file_id ?? "";
  }

  async sendVideoFromPath(chatId: number | string, localPath: string, caption?: string): Promise<string> {
    const msg = await this.requestForm<TelegramMessage>("sendVideo", await this.buildFileForm("video", chatId, localPath, caption));
    return msg.video?.file_id ?? "";
  }

  async sendAudioByFileId(chatId: number | string, fileId: string, caption?: string): Promise<void> {
    await this.requestJson("sendAudio", {
      chat_id: chatId,
      audio: fileId,
      ...(caption ? { caption, parse_mode: "HTML" } : {})
    });
  }

  async sendVideoByFileId(chatId: number | string, fileId: string, caption?: string): Promise<void> {
    await this.requestJson("sendVideo", {
      chat_id: chatId,
      video: fileId,
      supports_streaming: true,
      ...(caption ? { caption, parse_mode: "HTML" } : {})
    });
  }
}
